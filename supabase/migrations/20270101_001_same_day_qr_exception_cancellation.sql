-- QR exception cancellation, participant-side cancellation/rejoin guards.
BEGIN;
SELECT pg_advisory_xact_lock(2147483000,20261116);

CREATE OR REPLACE FUNCTION public.cancel_lesson_application_with_refund(p_lesson_application_id uuid, p_actor_performer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_app public.lesson_applications%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_teacher_user_id uuid;
  v_applicant_user_id uuid;
  v_source_id uuid;
  v_fee_amount integer;
  v_recipient_line_user_id text;
  v_notification_text text;
  v_refund jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  IF p_lesson_application_id IS NULL OR p_actor_performer_id IS NULL THEN
    RETURN jsonb_build_object('success',false,'errorMessage','レッスン応募IDまたは操作ユーザーが不正です');
  END IF;
  SELECT * INTO v_app FROM public.lesson_applications
  WHERE id=p_lesson_application_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン応募が見つかりません'); END IF;
  SELECT * INTO v_offer FROM public.lesson_offers WHERE id=v_app.lesson_offer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン募集が見つかりません'); END IF;
  SELECT p.user_id INTO v_teacher_user_id FROM public.performers p WHERE p.id=v_offer.performer_id;
  SELECT p.user_id INTO v_applicant_user_id FROM public.performers p WHERE p.id=v_app.applicant_performer_id;
  IF p_actor_performer_id NOT IN (v_offer.performer_id, v_app.applicant_performer_id) THEN
    RETURN jsonb_build_object('success',false,'errorMessage','このレッスンをキャンセルする権限がありません');
  END IF;
  IF p_actor_performer_id = v_app.applicant_performer_id AND EXISTS (
    SELECT 1 FROM public.participant_management pm
    WHERE pm.case_type='lesson_offer' AND pm.source_record_id=v_app.id
      AND pm.source_type='same_day_qr' AND pm.status='active'
  ) THEN
    RETURN jsonb_build_object('success',false,'errorMessage','同日QR参加は参加者側からキャンセルできません');
  END IF;
  IF v_app.status='cancelled' THEN
    RETURN jsonb_build_object('success',true,'alreadyCancelled',true,'refundAmount',0);
  END IF;
  IF v_app.completed_at IS NOT NULL OR v_app.completion_disputed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'errorMessage','完了済み、または異議申し立て中のレッスンはキャンセルできません');
  END IF;
  IF v_app.status='completed' THEN
    RETURN jsonb_build_object('success',false,'errorMessage','完了済みレッスンはキャンセルできません');
  END IF;
  IF v_app.status IS DISTINCT FROM 'matched' THEN
    RETURN jsonb_build_object('success',false,'errorMessage','成立済みレッスンのみキャンセルできます');
  END IF;
  SELECT s.coin_transaction_id, s.fee_amount_coins
  INTO v_source_id, v_fee_amount
  FROM public.lesson_fee_snapshots s
  WHERE s.lesson_application_id=v_app.id;
  IF NOT FOUND OR v_fee_amount IS NULL OR v_fee_amount < 0 THEN
    RAISE EXCEPTION 'レッスン手数料スナップショットが不正です。キャンセルを中止しました';
  END IF;
  IF v_fee_amount > 0 AND v_source_id IS NULL THEN
    RAISE EXCEPTION '返金元取引がないためキャンセルを中止しました';
  END IF;
  IF v_fee_amount = 0 AND v_source_id IS NOT NULL THEN
    RAISE EXCEPTION '手数料スナップショットと返金元取引が一致しません';
  END IF;
  IF v_source_id IS NOT NULL THEN
    v_refund := public.refund_coin_transaction(v_source_id,'レッスン成立後キャンセル');
  ELSE
    v_refund := jsonb_build_object('success',true,'refundAmount',0,'alreadyRefunded',false);
  END IF;
  IF COALESCE((v_refund->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'レッスンキャンセルの返金処理に失敗したため、キャンセルを中止しました';
  END IF;
  UPDATE public.lesson_applications SET status='cancelled' WHERE id=v_app.id;
  IF p_actor_performer_id = v_offer.performer_id THEN
    SELECT u.line_user_id INTO v_recipient_line_user_id
    FROM public.users u WHERE u.id = v_applicant_user_id
      AND u.account_status = 'active'
      AND NULLIF(u.line_user_id, '') IS NOT NULL
      AND u.line_user_id NOT LIKE 'withdrawn:%';
  ELSE
    SELECT u.line_user_id INTO v_recipient_line_user_id
    FROM public.users u WHERE u.id = v_teacher_user_id
      AND u.account_status = 'active'
      AND NULLIF(u.line_user_id, '') IS NOT NULL
      AND u.line_user_id NOT LIKE 'withdrawn:%';
  END IF;
  IF v_recipient_line_user_id IS NOT NULL THEN
    v_notification_text := 'レッスンがキャンセルされました。募集：' || COALESCE(v_offer.title, 'レッスン') || chr(10) || '詳細はLINEミニアプリでご確認ください。';
    INSERT INTO public.line_notification_outbox (event_key, recipient_line_user_id, messages)
    VALUES (
      'lesson_cancelled:' || v_app.id::text || ':' || p_actor_performer_id::text,
      v_recipient_line_user_id,
      jsonb_build_array(jsonb_build_object('type', 'text', 'text', v_notification_text))
    ) ON CONFLICT (event_key) DO NOTHING;
  END IF;
  RETURN jsonb_build_object('success',true,'lessonApplicationId',v_app.id,
    'refundAmount',COALESCE((v_refund->>'refundAmount')::integer,0),
    'balanceAfter',v_refund->'balanceAfter');
END;
$function$;
CREATE OR REPLACE FUNCTION public.cancel_live_event_participation(p_event_id uuid, p_performer_id uuid)
 RETURNS TABLE(success boolean, result_code text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
                                                                                                                                                                                            DECLARE v_event public.live_events%ROWTYPE; v_participant public.live_event_participants%ROWTYPE;
                                                                                                                                                                                            BEGIN
                                                                                                                                                                                              PERFORM pg_advisory_xact_lock(2147483000, 20261116);
                                                                                                                                                                                                SELECT * INTO v_event FROM public.live_events WHERE id=p_event_id FOR UPDATE;
                                                                                                                                                                                                  IF NOT FOUND THEN RETURN QUERY SELECT false,'not_found'; RETURN; END IF;
                                                                                                                                                                                                    IF now() >= v_event.application_deadline THEN RETURN QUERY SELECT false,'deadline_passed'; RETURN; END IF;
                                                                                                                                                                                                      SELECT * INTO v_participant FROM public.live_event_participants WHERE live_event_id=p_event_id AND performer_id=p_performer_id AND status='confirmed' FOR UPDATE;
                                                                                                                                                                                                        IF NOT FOUND THEN RETURN QUERY SELECT false,'not_joined'; RETURN; END IF;
IF EXISTS (
  SELECT 1 FROM public.participant_management pm
  WHERE pm.case_type='live_event' AND pm.source_record_id=v_participant.id
    AND pm.source_type='same_day_qr' AND pm.status='active'
) THEN
  RETURN QUERY SELECT false,'qr_host_only'; RETURN;
END IF;
                                                                                                                                                                                                          UPDATE public.live_event_participants SET status='cancelled', cancelled_at=now() WHERE id=v_participant.id;
                                                                                                                                                                                                            IF v_event.status='closed' AND now() < v_event.application_deadline THEN
                                                                                                                                                                                                                UPDATE public.live_events SET status='open', updated_at=now() WHERE id=p_event_id;
                                                                                                                                                                                                                  END IF;
                                                                                                                                                                                                                    RETURN QUERY SELECT true,'cancelled';
                                                                                                                                                                                                                    END $function$;


CREATE OR REPLACE FUNCTION public.cancel_match_with_notification_outbox(p_match_id uuid, p_facility_id uuid, p_actor_user_id uuid, p_actor_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_match public.matches%ROWTYPE;
  v_request public.performance_requests%ROWTYPE;
  v_result jsonb;
  v_is_facility_actor boolean := false;
  v_is_performer_actor boolean := false;
  v_text text;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  IF p_actor_user_id IS NULL OR p_actor_role IS NULL
     OR p_actor_role NOT IN ('facility', 'performer') THEN
    RAISE EXCEPTION 'A valid actor user ID and role are required';
  END IF;

  SELECT * INTO v_match FROM public.matches WHERE id = p_match_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'errorMessage', 'マッチングが見つかりません');
  END IF;
  SELECT * INTO v_request FROM public.performance_requests WHERE id = v_match.request_id;
  IF NOT FOUND OR v_request.facility_id IS DISTINCT FROM p_facility_id THEN
    RETURN jsonb_build_object('success', false, 'errorMessage', 'この案件をキャンセルする権限がありません');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.facilities f
    WHERE f.id = p_facility_id AND f.user_id = p_actor_user_id
  ) INTO v_is_facility_actor;
  SELECT EXISTS (
    SELECT 1 FROM public.performers p
    WHERE p.user_id = p_actor_user_id
      AND (
        (v_match.band_id IS NULL AND p.id = v_match.performer_id)
        OR (v_match.band_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.band_members bm
          WHERE bm.band_id = v_match.band_id AND bm.performer_id = p.id
            AND bm.status = 'active' AND bm.role = 'leader'
        ))
      )
  ) INTO v_is_performer_actor;

  IF p_actor_role = 'facility' AND NOT v_is_facility_actor THEN
    RETURN jsonb_build_object('success', false, 'errorMessage', 'この施設のキャンセル権限がありません');
  ELSIF p_actor_role = 'performer' AND NOT v_is_performer_actor THEN
    RETURN jsonb_build_object('success', false, 'errorMessage', 'この演奏者のキャンセル権限がありません');
  END IF;

  IF p_actor_role='performer' AND EXISTS (
    SELECT 1 FROM public.participant_management pm
    WHERE pm.case_type='performance_request' AND pm.source_record_id=p_match_id
      AND pm.source_type='same_day_qr' AND pm.status='active'
  ) THEN
    RETURN jsonb_build_object('success',false,'errorMessage','同日QR参加は参加者側からキャンセルできません');
  END IF;

  v_result := public.cancel_match_with_direct_invite_refund(p_match_id, p_facility_id);
  IF COALESCE((v_result->>'success')::boolean, false) IS NOT TRUE THEN
    RETURN v_result;
  END IF;

  v_text := CASE WHEN p_actor_role = 'facility'
    THEN '施設がマッチングをキャンセルしました。案件：'
    ELSE '演奏者がマッチングをキャンセルしました。案件：'
  END || COALESCE(v_request.title, '案件') || E'\nLINEミニアプリから詳細をご確認ください。';

  IF p_actor_role = 'facility' THEN
    INSERT INTO public.line_notification_outbox(event_key, recipient_line_user_id, messages)
    SELECT DISTINCT
      'match_cancelled:' || p_match_id::text || ':' || p_actor_user_id::text || ':' || u.line_user_id,
      u.line_user_id,
      jsonb_build_array(jsonb_build_object('type','text','text',v_text))
    FROM (
      SELECT v_match.performer_id AS performer_id
      UNION
      SELECT unnest(COALESCE(v_match.participant_performer_ids, ARRAY[]::uuid[]))
    ) ids
    JOIN public.performers p ON p.id = ids.performer_id
    JOIN public.users u ON u.id = p.user_id
    WHERE u.account_status = 'active'
      AND NULLIF(u.line_user_id, '') IS NOT NULL
      AND u.line_user_id NOT LIKE 'withdrawn:%'
      AND u.id IS DISTINCT FROM p_actor_user_id
    ON CONFLICT (event_key) DO NOTHING;
  ELSE
    INSERT INTO public.line_notification_outbox(event_key, recipient_line_user_id, messages)
    SELECT
      'match_cancelled:' || p_match_id::text || ':' || p_actor_user_id::text || ':' || u.line_user_id,
      u.line_user_id,
      jsonb_build_array(jsonb_build_object('type','text','text',v_text))
    FROM public.facilities f
    JOIN public.users u ON u.id = f.user_id
    WHERE f.id = p_facility_id
      AND u.account_status = 'active'
      AND NULLIF(u.line_user_id, '') IS NOT NULL
      AND u.line_user_id NOT LIKE 'withdrawn:%'
      AND u.id IS DISTINCT FROM p_actor_user_id
    ON CONFLICT (event_key) DO NOTHING;
  END IF;
  RETURN v_result;
END;
$function$;
CREATE OR REPLACE FUNCTION public.join_live_event(p_event_id uuid, p_performer_id uuid)
 RETURNS TABLE(success boolean, result_code text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
                                                                                                                            DECLARE v_event public.live_events%ROWTYPE; v_count integer; v_existing public.live_event_participants%ROWTYPE; v_has_existing boolean := false;
                                                                                                                            BEGIN
                                                                                                                              PERFORM pg_advisory_xact_lock(2147483000, 20261116);
                                                                                                                                SELECT * INTO v_event FROM public.live_events WHERE id = p_event_id FOR UPDATE;
                                                                                                                                  IF NOT FOUND THEN RETURN QUERY SELECT false, 'not_found'; RETURN; END IF;
                                                                                                                                    IF v_event.status <> 'open' THEN RETURN QUERY SELECT false, 'not_open'; RETURN; END IF;
                                                                                                                                      IF now() >= v_event.application_deadline THEN
                                                                                                                                          UPDATE public.live_events SET status='closed', updated_at=now() WHERE id=p_event_id;
                                                                                                                                              RETURN QUERY SELECT false, 'deadline_passed'; RETURN;
                                                                                                                                                END IF;
                                                                                                                                                  IF v_event.event_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN RETURN QUERY SELECT false, 'event_passed'; RETURN; END IF;
                                                                                                                                                    IF p_performer_id = v_event.host_performer_id THEN RETURN QUERY SELECT false, 'host_cannot_join'; RETURN; END IF;
                                                                                                                                                      SELECT * INTO v_existing FROM public.live_event_participants WHERE live_event_id=p_event_id AND performer_id=p_performer_id FOR UPDATE;
                                                                                                                                                        v_has_existing := FOUND;
IF v_has_existing AND EXISTS (
  SELECT 1 FROM public.participant_management pm
  WHERE pm.case_type='live_event' AND pm.source_record_id=v_existing.id
    AND pm.source_type='same_day_qr'
) THEN
  RETURN QUERY SELECT false,'qr_no_rejoin'; RETURN;
END IF;
                                                                                                                                                          IF v_has_existing AND v_existing.status='confirmed' THEN RETURN QUERY SELECT false, 'already_joined'; RETURN; END IF;
                                                                                                                                                            SELECT count(*) INTO v_count FROM public.live_event_participants WHERE live_event_id=p_event_id AND status='confirmed';
                                                                                                                                                              IF v_count >= v_event.capacity THEN
                                                                                                                                                                  UPDATE public.live_events SET status='closed', updated_at=now() WHERE id=p_event_id;
                                                                                                                                                                      RETURN QUERY SELECT false, 'full'; RETURN;
                                                                                                                                                                        END IF;
                                                                                                                                                                          IF v_has_existing THEN
                                                                                                                                                                              UPDATE public.live_event_participants SET status='confirmed', joined_at=now(), cancelled_at=NULL WHERE id=v_existing.id;
                                                                                                                                                                                ELSE
                                                                                                                                                                                    INSERT INTO public.live_event_participants(live_event_id, performer_id) VALUES (p_event_id,p_performer_id);
                                                                                                                                                                                      END IF;
                                                                                                                                                                                        SELECT count(*) INTO v_count FROM public.live_event_participants WHERE live_event_id=p_event_id AND status='confirmed';
                                                                                                                                                                                          IF v_count >= v_event.capacity THEN UPDATE public.live_events SET status='closed', updated_at=now() WHERE id=p_event_id; END IF;
                                                                                                                                                                                            RETURN QUERY SELECT true, 'confirmed';
                                                                                                                                                                                            END $function$;


CREATE OR REPLACE FUNCTION public.issue_same_day_qr_token(p_case_type text, p_case_id uuid, p_token_hash text, p_actor_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_token_id uuid; v_owner_user_id uuid; v_status text; v_request_type text; v_deleted_at timestamptz; v_performance_date date;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000,20261116);
  IF p_case_type NOT IN ('performance_request','live_event','lesson_offer')
     OR p_case_id IS NULL OR p_actor_user_id IS NULL
     OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'QR発行情報が正しくありません';
  END IF;

  IF p_case_type='performance_request' THEN
    SELECT f.user_id,pr.status,pr.request_type,pr.deleted_at,pr.performance_date
      INTO v_owner_user_id,v_status,v_request_type,v_deleted_at,v_performance_date
    FROM public.performance_requests pr JOIN public.facilities f ON f.id=pr.facility_id
    WHERE pr.id=p_case_id FOR UPDATE OF pr;
    IF NOT FOUND OR v_owner_user_id IS DISTINCT FROM p_actor_user_id
       OR v_deleted_at IS NOT NULL OR v_status NOT IN ('open','matched','closed')
       OR v_request_type NOT IN ('live','festival','session','rental')
       OR v_performance_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RAISE EXCEPTION 'この案件ではQRを発行できません';
    END IF;
  ELSIF p_case_type='live_event' THEN
    SELECT p.user_id,e.status INTO v_owner_user_id,v_status
    FROM public.live_events e JOIN public.performers p ON p.id=e.host_performer_id
    WHERE e.id=p_case_id FOR UPDATE OF e;
    IF NOT FOUND OR v_owner_user_id IS DISTINCT FROM p_actor_user_id OR v_status NOT IN ('open','closed') THEN
      RAISE EXCEPTION 'このライブではQRを発行できません';
    END IF;
  ELSE
    SELECT p.user_id,lo.status INTO v_owner_user_id,v_status
    FROM public.lesson_offers lo JOIN public.performers p ON p.id=lo.performer_id
    WHERE lo.id=p_case_id FOR UPDATE OF lo;
    IF NOT FOUND OR v_owner_user_id IS DISTINCT FROM p_actor_user_id OR v_status NOT IN ('open','closed') THEN
      RAISE EXCEPTION 'このレッスンではQRを発行できません';
    END IF;
  END IF;

  UPDATE public.same_day_qr_tokens
  SET status='revoked',revoked_at=now()
  WHERE case_type=p_case_type AND case_id=p_case_id AND status='active';

  INSERT INTO public.same_day_qr_tokens(case_type,case_id,token_hash,status,issued_by)
  VALUES(p_case_type,p_case_id,p_token_hash,'active',p_actor_user_id)
  RETURNING id INTO v_token_id;
  RETURN v_token_id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.revoke_same_day_qr_token(p_case_type text, p_case_id uuid, p_actor_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_owner_user_id uuid; v_updated integer;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000,20261116);
  IF p_case_type='performance_request' THEN
    SELECT f.user_id INTO v_owner_user_id FROM public.performance_requests pr
    JOIN public.facilities f ON f.id=pr.facility_id WHERE pr.id=p_case_id;
  ELSIF p_case_type IN ('live_event','lesson_offer') THEN
    IF p_case_type='live_event' THEN
      SELECT p.user_id INTO v_owner_user_id FROM public.live_events e
      JOIN public.performers p ON p.id=e.host_performer_id WHERE e.id=p_case_id;
    ELSE
      SELECT p.user_id INTO v_owner_user_id FROM public.lesson_offers lo
      JOIN public.performers p ON p.id=lo.performer_id WHERE lo.id=p_case_id;
    END IF;
  ELSE
    RETURN false;
  END IF;
  IF v_owner_user_id IS DISTINCT FROM p_actor_user_id THEN RETURN false; END IF;
  UPDATE public.same_day_qr_tokens SET status='revoked',revoked_at=now()
  WHERE case_type=p_case_type AND case_id=p_case_id AND status='active';
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.join_lesson_offer_same_day_qr(p_lesson_offer_id uuid, p_applicant_performer_id uuid, p_message text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_teacher_performer_id uuid;
  v_teacher_user_id uuid;
  v_lesson_fee integer;
  v_capacity integer;
  v_offer_status text;
  v_matched_count integer;
  v_application_id uuid;
  v_balance integer;
  v_new_balance integer;
  v_charge integer;
  v_fee_rate numeric(5,2);
  v_yen_per_coin numeric(12,4);
  v_fee_yen bigint;
  v_tx_id uuid;
  v_teacher_status text;
  v_applicant_status text;
  v_applicant_user_id uuid;
  v_applicant_level text;
  v_target_levels text[];
  v_lesson_date date;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  SELECT lo.performer_id, p.user_id, lo.lesson_fee, lo.capacity, lo.status,
         lo.target_levels, lo.lesson_date
  INTO v_teacher_performer_id, v_teacher_user_id, v_lesson_fee, v_capacity,
       v_offer_status, v_target_levels, v_lesson_date
  FROM public.lesson_offers lo
  JOIN public.performers p ON p.id = lo.performer_id
  WHERE lo.id = p_lesson_offer_id
  FOR UPDATE OF lo;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'レッスン募集が見つかりません');
  END IF;
  IF v_offer_status NOT IN ('open','closed') THEN
    RETURN jsonb_build_object('success', false, 'error', 'このレッスンは募集を終了しています');
  END IF;
  IF v_lesson_date IS NOT NULL
     AND v_lesson_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
    RETURN jsonb_build_object('success', false, 'error', '開催日を過ぎたレッスンには応募できません');
  END IF;
  IF p_applicant_performer_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '応募する演奏者が見つかりません');
  END IF;
  SELECT p.user_id, p.status_level, u.account_status
  INTO v_applicant_user_id, v_applicant_level, v_applicant_status
  FROM public.performers p
  JOIN public.users u ON u.id = p.user_id
  WHERE p.id = p_applicant_performer_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', '応募する演奏者が見つかりません');
  END IF;
  IF p_applicant_performer_id = v_teacher_performer_id
     OR v_applicant_user_id = v_teacher_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', '自分自身のレッスンには応募できません');
  END IF;
  IF v_applicant_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', '有効なアカウントが必要です');
  END IF;
  IF COALESCE(cardinality(v_target_levels), 0) > 0 AND (
    v_applicant_level IS NULL OR NOT EXISTS (
      SELECT 1
      FROM unnest(v_target_levels) AS target(level)
      WHERE
        CASE lower(btrim(target.level))
          WHEN 'beginner' THEN 'beginner'
          WHEN '初心者' THEN 'beginner'
          WHEN '初級' THEN 'beginner'
          WHEN '初級者' THEN 'beginner'
          WHEN 'amateur' THEN 'amateur'
          WHEN 'アマ' THEN 'amateur'
          WHEN 'アマチュア' THEN 'amateur'
          WHEN 'pro' THEN 'pro'
          WHEN 'プロ' THEN 'pro'
          WHEN 'プロフェッショナル' THEN 'pro'
          ELSE lower(btrim(target.level))
        END
        =
        CASE lower(btrim(v_applicant_level))
          WHEN 'beginner' THEN 'beginner'
          WHEN '初心者' THEN 'beginner'
          WHEN '初級' THEN 'beginner'
          WHEN '初級者' THEN 'beginner'
          WHEN 'amateur' THEN 'amateur'
          WHEN 'アマ' THEN 'amateur'
          WHEN 'アマチュア' THEN 'amateur'
          WHEN 'pro' THEN 'pro'
          WHEN 'プロ' THEN 'pro'
          WHEN 'プロフェッショナル' THEN 'pro'
          ELSE lower(btrim(v_applicant_level))
        END
    )
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', '登録プロフィールの演奏者レベルが募集対象外のため応募できません');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.lesson_applications
    WHERE lesson_offer_id = p_lesson_offer_id
      AND applicant_performer_id = p_applicant_performer_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'このレッスンにはすでに応募しています');
  END IF;

  SELECT COUNT(*)::integer INTO v_matched_count
  FROM public.lesson_applications
  WHERE lesson_offer_id = p_lesson_offer_id AND status = 'matched';
  -- QR join is authorized by the organizer; ignore the ordinary capacity.
  v_capacity := GREATEST(v_capacity, v_matched_count + 2);

  IF v_matched_count >= v_capacity THEN
    UPDATE public.lesson_offers SET status = 'closed' WHERE id = p_lesson_offer_id;
    RETURN jsonb_build_object('success', false, 'error', 'このレッスンは定員に達しています');
  END IF;

  SELECT COALESCE(s.lesson_match_fee_percent, 10),
         COALESCE(s.coin_purchase_yen_per_coin, 10)
  INTO v_fee_rate, v_yen_per_coin
  FROM public.coin_rate_settings s WHERE s.id = 1;
  IF NOT FOUND OR v_fee_rate < 0 OR v_fee_rate > 100 OR v_yen_per_coin <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'レッスン成立手数料の設定が正しくありません');
  END IF;
  v_fee_yen := CEIL(GREATEST(v_lesson_fee, 0)::numeric * v_fee_rate / 100.0)::bigint;
  v_charge := CEIL(v_fee_yen / v_yen_per_coin)::integer;

  SELECT u.coin_balance, u.account_status
  INTO v_balance, v_teacher_status
  FROM public.users u WHERE u.id = v_teacher_user_id FOR UPDATE;
  IF NOT FOUND OR v_balance IS NULL OR v_teacher_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('success', false, 'error', '講師アカウントを確認できません');
  END IF;
  IF EXISTS (SELECT 1 FROM public.stripe_account_financial_holds h WHERE h.user_id=v_teacher_user_id AND h.is_active=true) THEN
    RETURN jsonb_build_object('success', false, 'error', '決済確認中のため、現在コイン利用を停止しています。運営へお問い合わせください');
  END IF;
  IF v_balance < 0 OR v_balance < v_charge THEN
    RETURN jsonb_build_object('success', false, 'error', '講師のコイン残高が不足しているため成立できません');
  END IF;

  INSERT INTO public.lesson_applications (
    lesson_offer_id, applicant_performer_id, message, status, matched_at
  ) VALUES (
    p_lesson_offer_id, p_applicant_performer_id, p_message, 'matched', now()
  ) RETURNING id INTO v_application_id;

  v_new_balance := v_balance - v_charge;
  IF v_charge > 0 THEN
    UPDATE public.users SET coin_balance = v_new_balance WHERE id = v_teacher_user_id;
    INSERT INTO public.coin_transactions (
      user_id, amount, transaction_type, description, balance_after,
      created_by_user_id, idempotency_key
    ) VALUES (
      v_teacher_user_id, -v_charge, 'lesson_match_fee', 'レッスン成立手数料',
      v_new_balance, v_teacher_user_id, 'lesson_match_fee:' || v_application_id::text
    ) RETURNING id INTO v_tx_id;
  ELSE
    v_new_balance := v_balance;
  END IF;

  INSERT INTO public.lesson_fee_snapshots (
    lesson_application_id, lesson_offer_id, payer_user_id, base_amount_yen,
    fee_percent, fee_amount_yen, yen_per_coin, fee_amount_coins,
    coin_transaction_id, charged_at
  ) VALUES (
    v_application_id, p_lesson_offer_id, v_teacher_user_id, v_lesson_fee,
    v_fee_rate, v_fee_yen, v_yen_per_coin, v_charge, v_tx_id,
    CASE WHEN v_charge > 0 THEN now() ELSE NULL END
  );

  UPDATE public.lesson_offers
  SET status = CASE WHEN v_matched_count + 1 >= v_capacity THEN 'closed' ELSE status END
  WHERE id = p_lesson_offer_id;

  RETURN jsonb_build_object(
    'success', true, 'application_id', v_application_id,
    'coins_charged', v_charge, 'balance_after', v_new_balance,
    'lesson_fee', v_lesson_fee, 'message', 'レッスンが成立しました'
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.join_same_day_qr(p_token_hash text, p_user_id uuid, p_performer_id uuid, p_band_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_token public.same_day_qr_tokens%ROWTYPE;
  v_user_status text;
  v_performer_user_id uuid;
  v_event public.live_events%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_request public.performance_requests%ROWTYPE;
  v_source_id uuid;
  v_management_id uuid;
  v_match_id uuid;
  v_application_id uuid;
  v_attempt_id uuid;
  v_fee integer;
  v_accept record;
  v_result jsonb;
  v_teacher_line text;
  v_host_line text;
  v_error text;
  v_member_ids uuid[];
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000,20261116);
  SELECT * INTO v_token FROM public.same_day_qr_tokens
  WHERE token_hash=p_token_hash AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'result_code','invalid_qr'); END IF;

  SELECT u.account_status,p.user_id INTO v_user_status,v_performer_user_id
  FROM public.users u JOIN public.performers p ON p.user_id=u.id
  WHERE u.id=p_user_id AND p.id=p_performer_id;
  IF NOT FOUND OR v_user_status IS DISTINCT FROM 'active' OR v_performer_user_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('success',false,'result_code','performer_required');
  END IF;

  PERFORM set_config('app.participant_source','same_day_qr',true);

  IF v_token.case_type='live_event' THEN
    IF p_band_id IS NOT NULL THEN RETURN jsonb_build_object('success',false,'result_code','band_not_allowed'); END IF;
    SELECT * INTO v_event FROM public.live_events WHERE id=v_token.case_id FOR UPDATE;
    IF NOT FOUND OR v_event.status NOT IN ('open','closed')
       OR v_event.event_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF v_event.host_performer_id=p_performer_id THEN
      RETURN jsonb_build_object('success',false,'result_code','host_cannot_join');
    END IF;
    IF EXISTS(SELECT 1 FROM public.live_event_participants
      WHERE live_event_id=v_event.id AND performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;
    IF EXISTS(SELECT 1 FROM public.same_day_qr_identity_claims
      WHERE case_type='live_event' AND case_id=v_event.id AND performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;

    INSERT INTO public.live_event_participants(live_event_id,performer_id,status)
    VALUES(v_event.id,p_performer_id,'confirmed') RETURNING id INTO v_source_id;
    SELECT id INTO v_management_id FROM public.participant_management
    WHERE case_type='live_event' AND source_record_id=v_source_id;
    IF v_management_id IS NULL THEN RAISE EXCEPTION '参加者管理レコードを作成できません'; END IF;
    INSERT INTO public.same_day_qr_identity_claims(case_type,case_id,performer_id,participant_management_id,source_record_id)
    VALUES('live_event',v_event.id,p_performer_id,v_management_id,v_source_id);

    SELECT u.line_user_id INTO v_host_line FROM public.performers p
    JOIN public.users u ON u.id=p.user_id
    WHERE p.id=v_event.host_performer_id AND u.account_status='active'
      AND NULLIF(u.line_user_id,'') IS NOT NULL AND u.line_user_id NOT LIKE 'withdrawn:%';
    IF v_host_line IS NOT NULL THEN
      INSERT INTO public.line_notification_outbox(event_key,recipient_line_user_id,messages)
      VALUES(
        'same_day_qr_live_join:'||v_source_id::text||':host',
        v_host_line,
        jsonb_build_array(jsonb_build_object('type','text','text',
          'ライブ「'||COALESCE(v_event.title,'ライブ')||'」に同日QRから参加者が加わりました。'))
      ) ON CONFLICT(event_key) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('success',true,'result_code','confirmed','case_type','live_event','source_record_id',v_source_id,'participant_management_id',v_management_id);
  ELSIF v_token.case_type='lesson_offer' THEN
    IF p_band_id IS NOT NULL THEN RETURN jsonb_build_object('success',false,'result_code','band_not_allowed'); END IF;
    SELECT * INTO v_offer FROM public.lesson_offers WHERE id=v_token.case_id FOR UPDATE;
    IF NOT FOUND OR v_offer.status NOT IN ('open','closed')
       OR (v_offer.lesson_date IS NOT NULL AND v_offer.lesson_date < (now() AT TIME ZONE 'Asia/Tokyo')::date) THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF v_offer.performer_id=p_performer_id THEN
      RETURN jsonb_build_object('success',false,'result_code','host_cannot_join');
    END IF;
    IF EXISTS(SELECT 1 FROM public.lesson_applications
      WHERE lesson_offer_id=v_offer.id AND applicant_performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;
    IF EXISTS(SELECT 1 FROM public.same_day_qr_identity_claims
      WHERE case_type='lesson_offer' AND case_id=v_offer.id AND performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;

    v_result := public.join_lesson_offer_same_day_qr(v_offer.id,p_performer_id,'同日QRからの直接参加');
    IF NOT COALESCE((v_result->>'success')::boolean,false) THEN
      RETURN jsonb_build_object('success',false,'result_code','join_failed','error',COALESCE(v_result->>'error','レッスンを成立できませんでした'));
    END IF;
    v_source_id := (v_result->>'application_id')::uuid;
    SELECT id INTO v_management_id FROM public.participant_management
    WHERE case_type='lesson_offer' AND source_record_id=v_source_id;
    IF v_management_id IS NULL THEN RAISE EXCEPTION '参加者管理レコードを作成できません'; END IF;
    INSERT INTO public.same_day_qr_identity_claims(case_type,case_id,performer_id,participant_management_id,source_record_id)
    VALUES('lesson_offer',v_offer.id,p_performer_id,v_management_id,v_source_id);

    SELECT u.line_user_id INTO v_teacher_line FROM public.performers p
    JOIN public.users u ON u.id=p.user_id
    WHERE p.id=v_offer.performer_id AND u.account_status='active'
      AND NULLIF(u.line_user_id,'') IS NOT NULL AND u.line_user_id NOT LIKE 'withdrawn:%';
    IF v_teacher_line IS NOT NULL THEN
      INSERT INTO public.line_notification_outbox(event_key,recipient_line_user_id,messages)
      VALUES(
        'same_day_qr_lesson_join:'||v_source_id::text||':teacher',
        v_teacher_line,
        jsonb_build_array(jsonb_build_object('type','text','text',
          'レッスン「'||COALESCE(v_offer.title,'レッスン')||'」に同日QRから参加者が加わり、レッスンが成立しました。'))
      ) ON CONFLICT(event_key) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('success',true,'result_code','confirmed','case_type','lesson_offer','source_record_id',v_source_id,'participant_management_id',v_management_id);
  ELSE
    SELECT * INTO v_request FROM public.performance_requests
    WHERE id=v_token.case_id FOR UPDATE;
    IF NOT FOUND OR v_request.deleted_at IS NOT NULL
       OR v_request.status NOT IN ('open','matched','closed')
       OR v_request.request_type NOT IN ('live','festival','session','rental')
       OR v_request.performance_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF p_band_id IS NOT NULL AND v_request.request_type NOT IN ('live','festival') THEN
      RETURN jsonb_build_object('success',false,'result_code','band_not_allowed');
    END IF;
    IF p_band_id IS NULL THEN
      IF EXISTS(SELECT 1 FROM public.applications WHERE request_id=v_request.id AND performer_id=p_performer_id AND band_id IS NULL) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
      IF EXISTS(SELECT 1 FROM public.same_day_qr_identity_claims
        WHERE case_type='performance_request' AND case_id=v_request.id AND performer_id=p_performer_id) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_joined');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.application_attempts aa
        JOIN public.applications app ON app.id=aa.application_id
        WHERE aa.request_id=v_request.id AND aa.status='pending'
          AND app.status='pending'
          AND p_performer_id=ANY(COALESCE(aa.participant_performer_ids,ARRAY[]::uuid[]))
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
    ELSE
      IF NOT EXISTS(SELECT 1 FROM public.bands b JOIN public.band_members bm ON bm.band_id=b.id
        WHERE b.id=p_band_id AND b.status='active' AND bm.performer_id=p_performer_id
          AND bm.status='active' AND bm.role='leader') THEN
        RETURN jsonb_build_object('success',false,'result_code','band_leader_required');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.applications WHERE request_id=v_request.id AND band_id=p_band_id
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.band_members bm
        JOIN public.same_day_qr_identity_claims qc
          ON qc.case_type='performance_request' AND qc.case_id=v_request.id
         AND qc.performer_id=bm.performer_id
        WHERE bm.band_id=p_band_id AND bm.status='active'
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_joined');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.application_attempts aa
        JOIN public.applications app ON app.id=aa.application_id
        WHERE aa.request_id=v_request.id AND aa.status='pending'
          AND app.status='pending'
          AND COALESCE(aa.participant_performer_ids,ARRAY[]::uuid[])
              && ARRAY(SELECT bm.performer_id FROM public.band_members bm
                       WHERE bm.band_id=p_band_id AND bm.status='active')
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
    END IF;

    SELECT COALESCE(application_fee_coins,10) INTO v_fee
    FROM public.coin_rate_settings WHERE id=1;
    IF NOT FOUND OR v_fee<1 OR v_fee>1000000 THEN
      RETURN jsonb_build_object('success',false,'result_code','invalid_fee_setting');
    END IF;

    BEGIN
      INSERT INTO public.applications(request_id,performer_id,band_id,message,status,source)
      VALUES(v_request.id,p_performer_id,p_band_id,'同日QRからの直接参加','pending',
        CASE WHEN p_band_id IS NULL THEN 'performer_apply' ELSE 'band_apply' END)
      RETURNING id INTO v_application_id;

      v_attempt_id := gen_random_uuid();
      INSERT INTO public.application_attempts(
        id,application_id,request_id,performer_id,band_id,payer_user_id,
        source,fee_type,fee_amount,fee_due,status,started_at,expires_at
      ) VALUES (
        v_attempt_id,v_application_id,v_request.id,p_performer_id,p_band_id,p_user_id,
        CASE WHEN p_band_id IS NULL THEN 'performer_apply' ELSE 'band_apply' END,
        'application_fee',v_fee,true,'pending',now(),now()+interval '1 hour'
      );

      PERFORM set_config('app.same_day_qr_bypass_capacity','on',true);
      SELECT * INTO v_accept FROM public.accept_application_with_coins(
        v_request.id,v_application_id,(SELECT f.user_id FROM public.facilities f WHERE f.id=v_request.facility_id)
      );
      PERFORM set_config('app.same_day_qr_bypass_capacity','off',true);
      IF NOT COALESCE(v_accept.success,false) THEN
        RAISE EXCEPTION '%',COALESCE(v_accept.error_message,'マッチングを成立できませんでした');
      END IF;

      v_match_id := v_accept.match_id;
      SELECT id,participant_performer_ids INTO v_management_id,v_member_ids
      FROM public.participant_management
      WHERE case_type='performance_request' AND source_record_id=v_match_id;
      IF v_management_id IS NULL THEN RAISE EXCEPTION '参加者管理レコードを作成できません'; END IF;

      INSERT INTO public.same_day_qr_identity_claims(case_type,case_id,performer_id,participant_management_id,source_record_id)
      SELECT 'performance_request',v_request.id,member_id,v_management_id,v_match_id
      FROM unnest(v_member_ids) member_id;

      RETURN jsonb_build_object('success',true,'result_code','confirmed','case_type','performance_request',
        'source_record_id',v_match_id,'match_id',v_match_id,'participant_management_id',v_management_id);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.same_day_qr_bypass_capacity','off',true);
      GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
      RETURN jsonb_build_object('success',false,'result_code','join_failed','error',left(v_error,300));
    END;
  END IF;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.prevent_same_day_qr_rejoin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME='applications' THEN
    IF NEW.band_id IS NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.same_day_qr_identity_claims qc
        WHERE qc.case_type='performance_request' AND qc.case_id=NEW.request_id
          AND qc.performer_id=NEW.performer_id
      ) THEN
        RAISE EXCEPTION '同日QR参加のキャンセル後は再参加できません' USING ERRCODE='23505';
      END IF;
    ELSE
      IF EXISTS (
        SELECT 1 FROM public.participant_management pm
        WHERE pm.case_type='performance_request' AND pm.case_id=NEW.request_id
          AND pm.band_id=NEW.band_id AND pm.source_type='same_day_qr'
      ) OR EXISTS (
        SELECT 1 FROM public.band_members bm
        JOIN public.same_day_qr_identity_claims qc
          ON qc.case_type='performance_request' AND qc.case_id=NEW.request_id
         AND qc.performer_id=bm.performer_id
        WHERE bm.band_id=NEW.band_id AND bm.status='active'
      ) THEN
        RAISE EXCEPTION '同日QR参加のキャンセル後は再参加できません' USING ERRCODE='23505';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME='lesson_applications' THEN
    IF EXISTS (
      SELECT 1 FROM public.same_day_qr_identity_claims qc
      WHERE qc.case_type='lesson_offer' AND qc.case_id=NEW.lesson_offer_id
        AND qc.performer_id=NEW.applicant_performer_id
    ) THEN
      RAISE EXCEPTION '同日QR参加のキャンセル後は再参加できません' USING ERRCODE='23505';
    END IF;
  ELSIF TG_TABLE_NAME='live_event_participants' THEN
    IF EXISTS (
      SELECT 1 FROM public.same_day_qr_identity_claims qc
      WHERE qc.case_type='live_event' AND qc.case_id=NEW.live_event_id
        AND qc.performer_id=NEW.performer_id
    ) THEN
      RAISE EXCEPTION '同日QR参加のキャンセル後は再参加できません' USING ERRCODE='23505';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;

DROP TRIGGER IF EXISTS trg_prevent_same_day_qr_rejoin_applications ON public.applications;
CREATE TRIGGER trg_prevent_same_day_qr_rejoin_applications
BEFORE INSERT ON public.applications
FOR EACH ROW EXECUTE FUNCTION public.prevent_same_day_qr_rejoin();

DROP TRIGGER IF EXISTS trg_prevent_same_day_qr_rejoin_lessons ON public.lesson_applications;
CREATE TRIGGER trg_prevent_same_day_qr_rejoin_lessons
BEFORE INSERT ON public.lesson_applications
FOR EACH ROW EXECUTE FUNCTION public.prevent_same_day_qr_rejoin();

DROP TRIGGER IF EXISTS trg_prevent_same_day_qr_rejoin_live_events ON public.live_event_participants;
CREATE TRIGGER trg_prevent_same_day_qr_rejoin_live_events
BEFORE INSERT ON public.live_event_participants
FOR EACH ROW EXECUTE FUNCTION public.prevent_same_day_qr_rejoin();

REVOKE ALL ON FUNCTION public.prevent_same_day_qr_rejoin() FROM PUBLIC,anon,authenticated;


CREATE OR REPLACE FUNCTION public.cancel_same_day_qr_participation(p_case_type text, p_case_id uuid, p_participant_management_id uuid, p_actor_user_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_pm public.participant_management%ROWTYPE;
  v_request public.performance_requests%ROWTYPE;
  v_event public.live_events%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_facility_id uuid;
  v_facility_owner_user_id uuid;
  v_actor_is_admin boolean := false;
  v_host_performer_id uuid;
  v_host_user_id uuid;
  v_participant public.live_event_participants%ROWTYPE;
  v_result jsonb;
  v_reason text := NULLIF(left(btrim(COALESCE(p_reason,'')),500),'');
  v_line text;
  v_text text;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000,20261116);
  IF p_case_type NOT IN ('performance_request','live_event','lesson_offer')
     OR p_case_id IS NULL OR p_participant_management_id IS NULL OR p_actor_user_id IS NULL THEN
    RETURN jsonb_build_object('success',false,'errorMessage','キャンセル情報が正しくありません');
  END IF;
  SELECT COALESCE(u.user_type='admin',false) INTO v_actor_is_admin
  FROM public.users u WHERE u.id=p_actor_user_id AND u.account_status='active';

  SELECT * INTO v_pm FROM public.participant_management
  WHERE id=p_participant_management_id AND case_type=p_case_type AND case_id=p_case_id
  FOR UPDATE;
  IF NOT FOUND OR v_pm.source_type<>'same_day_qr' THEN
    RETURN jsonb_build_object('success',false,'errorMessage','同日QR参加者が見つかりません');
  END IF;
  IF v_pm.status='cancelled' THEN
    RETURN jsonb_build_object('success',false,'alreadyCancelled',true,'errorMessage','すでにキャンセルされています');
  END IF;

  IF p_case_type='performance_request' THEN
    SELECT * INTO v_request FROM public.performance_requests WHERE id=p_case_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','募集が見つかりません'); END IF;
    SELECT f.id,f.user_id INTO v_facility_id,v_facility_owner_user_id
    FROM public.facilities f WHERE f.id=v_request.facility_id;
    IF v_facility_id IS NULL OR
       (v_facility_owner_user_id IS DISTINCT FROM p_actor_user_id AND NOT COALESCE(v_actor_is_admin,false)) THEN
      RETURN jsonb_build_object('success',false,'errorMessage','主催施設または管理者のみキャンセルできます');
    END IF;

    v_result := public.cancel_match_with_notification_outbox(
      v_pm.source_record_id,v_facility_id,v_facility_owner_user_id,'facility'
    );
    IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE THEN RETURN v_result; END IF;

    IF v_reason IS NOT NULL THEN
      UPDATE public.line_notification_outbox
      SET messages=jsonb_build_array(jsonb_build_object(
        'type','text','text',COALESCE(messages->0->>'text','')||E'\nキャンセル理由：'||v_reason
      ))
      WHERE event_key LIKE 'match_cancelled:'||v_pm.source_record_id::text||':'||v_facility_owner_user_id::text||':%';
    END IF;

  ELSIF p_case_type='lesson_offer' THEN
    SELECT * INTO v_offer FROM public.lesson_offers WHERE id=p_case_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン募集が見つかりません'); END IF;
    SELECT p.id,p.user_id INTO v_host_performer_id,v_host_user_id
    FROM public.performers p WHERE p.id=v_offer.performer_id;
    IF v_host_user_id IS DISTINCT FROM p_actor_user_id AND NOT COALESCE(v_actor_is_admin,false) THEN
      RETURN jsonb_build_object('success',false,'errorMessage','講師または管理者のみキャンセルできます');
    END IF;

    v_result := public.cancel_lesson_application_with_refund(v_pm.source_record_id,v_host_performer_id);
    IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE THEN RETURN v_result; END IF;
    IF v_reason IS NOT NULL THEN
      UPDATE public.line_notification_outbox
      SET messages=jsonb_build_array(jsonb_build_object(
        'type','text','text',COALESCE(messages->0->>'text','')||E'\nキャンセル理由：'||v_reason
      ))
      WHERE event_key='lesson_cancelled:'||v_pm.source_record_id::text||':'||v_host_performer_id::text;
    END IF;

  ELSE
    SELECT * INTO v_event FROM public.live_events WHERE id=p_case_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','ライブ募集が見つかりません'); END IF;
    SELECT p.id,p.user_id INTO v_host_performer_id,v_host_user_id
    FROM public.performers p WHERE p.id=v_event.host_performer_id;
    IF v_host_user_id IS DISTINCT FROM p_actor_user_id AND NOT COALESCE(v_actor_is_admin,false) THEN
      RETURN jsonb_build_object('success',false,'errorMessage','主催者または管理者のみキャンセルできます');
    END IF;
    SELECT * INTO v_participant FROM public.live_event_participants
    WHERE id=v_pm.source_record_id AND live_event_id=p_case_id AND status='confirmed'
    FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','参加記録が見つかりません'); END IF;

    UPDATE public.live_event_participants
    SET status='cancelled',cancelled_at=now()
    WHERE id=v_participant.id;

    SELECT u.line_user_id INTO v_line
    FROM public.performers p JOIN public.users u ON u.id=p.user_id
    WHERE p.id=v_participant.performer_id AND u.account_status='active'
      AND NULLIF(u.line_user_id,'') IS NOT NULL AND u.line_user_id NOT LIKE 'withdrawn:%';
    IF v_line IS NOT NULL THEN
      v_text := 'ライブ「'||COALESCE(v_event.title,'ライブ')||'」への同日QR参加が主催者によりキャンセルされました。';
      IF v_reason IS NOT NULL THEN v_text := v_text||E'\nキャンセル理由：'||v_reason; END IF;
      INSERT INTO public.line_notification_outbox(event_key,recipient_line_user_id,messages)
      VALUES(
        'same_day_qr_cancelled:'||v_pm.id::text||':'||v_line,
        v_line,jsonb_build_array(jsonb_build_object('type','text','text',v_text))
      ) ON CONFLICT(event_key) DO NOTHING;
    END IF;
    v_result := jsonb_build_object('success',true,'refundAmount',0);
  END IF;

  UPDATE public.participant_management
  SET status='cancelled',cancelled_at=COALESCE(cancelled_at,now()),
      cancelled_by=p_actor_user_id,cancellation_reason=v_reason,updated_at=now()
  WHERE id=v_pm.id;
  RETURN COALESCE(v_result,'{}'::jsonb) || jsonb_build_object(
    'success',true,'participantManagementId',v_pm.id,
    'refundAmount',COALESCE((v_result->>'refundAmount')::integer,0)
  );
END;
$function$
;

REVOKE ALL ON FUNCTION public.cancel_same_day_qr_participation(text,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_same_day_qr_participation(text,uuid,uuid,uuid,text) TO service_role;


CREATE OR REPLACE FUNCTION public.join_same_day_qr(p_token_hash text, p_user_id uuid, p_performer_id uuid, p_band_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_token public.same_day_qr_tokens%ROWTYPE;
  v_user_status text;
  v_performer_user_id uuid;
  v_event public.live_events%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_request public.performance_requests%ROWTYPE;
  v_source_id uuid;
  v_management_id uuid;
  v_match_id uuid;
  v_application_id uuid;
  v_attempt_id uuid;
  v_fee integer;
  v_accept record;
  v_result jsonb;
  v_teacher_line text;
  v_host_line text;
  v_error text;
  v_member_ids uuid[];
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000,20261116);
  SELECT * INTO v_token FROM public.same_day_qr_tokens
  WHERE token_hash=p_token_hash AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'result_code','invalid_qr'); END IF;

  SELECT u.account_status,p.user_id INTO v_user_status,v_performer_user_id
  FROM public.users u JOIN public.performers p ON p.user_id=u.id
  WHERE u.id=p_user_id AND p.id=p_performer_id;
  IF NOT FOUND OR v_user_status IS DISTINCT FROM 'active' OR v_performer_user_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('success',false,'result_code','performer_required');
  END IF;

  PERFORM set_config('app.participant_source','same_day_qr',true);

  IF v_token.case_type='live_event' THEN
    IF p_band_id IS NOT NULL THEN RETURN jsonb_build_object('success',false,'result_code','band_not_allowed'); END IF;
    SELECT * INTO v_event FROM public.live_events WHERE id=v_token.case_id FOR UPDATE;
    IF NOT FOUND OR v_event.status NOT IN ('open','closed')
       OR v_event.event_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF v_event.host_performer_id=p_performer_id THEN
      RETURN jsonb_build_object('success',false,'result_code','host_cannot_join');
    END IF;
    IF EXISTS(SELECT 1 FROM public.live_event_participants
      WHERE live_event_id=v_event.id AND performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;
    IF EXISTS(SELECT 1 FROM public.same_day_qr_identity_claims
      WHERE case_type='live_event' AND case_id=v_event.id AND performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;

    INSERT INTO public.live_event_participants(live_event_id,performer_id,status)
    VALUES(v_event.id,p_performer_id,'confirmed') RETURNING id INTO v_source_id;
    SELECT id INTO v_management_id FROM public.participant_management
    WHERE case_type='live_event' AND source_record_id=v_source_id;
    IF v_management_id IS NULL THEN RAISE EXCEPTION '参加者管理レコードを作成できません'; END IF;
    INSERT INTO public.same_day_qr_identity_claims(case_type,case_id,performer_id,participant_management_id,source_record_id)
    VALUES('live_event',v_event.id,p_performer_id,v_management_id,v_source_id);

    SELECT u.line_user_id INTO v_host_line FROM public.performers p
    JOIN public.users u ON u.id=p.user_id
    WHERE p.id=v_event.host_performer_id AND u.account_status='active'
      AND NULLIF(u.line_user_id,'') IS NOT NULL AND u.line_user_id NOT LIKE 'withdrawn:%';
    IF v_host_line IS NOT NULL THEN
      INSERT INTO public.line_notification_outbox(event_key,recipient_line_user_id,messages)
      VALUES(
        'same_day_qr_live_join:'||v_source_id::text||':host',
        v_host_line,
        jsonb_build_array(jsonb_build_object('type','text','text',
          'ライブ「'||COALESCE(v_event.title,'ライブ')||'」に同日QRから参加者が加わりました。'))
      ) ON CONFLICT(event_key) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('success',true,'result_code','confirmed','case_type','live_event','source_record_id',v_source_id,'participant_management_id',v_management_id);
  ELSIF v_token.case_type='lesson_offer' THEN
    IF p_band_id IS NOT NULL THEN RETURN jsonb_build_object('success',false,'result_code','band_not_allowed'); END IF;
    SELECT * INTO v_offer FROM public.lesson_offers WHERE id=v_token.case_id FOR UPDATE;
    IF NOT FOUND OR v_offer.status NOT IN ('open','closed')
       OR (v_offer.lesson_date IS NOT NULL AND v_offer.lesson_date < (now() AT TIME ZONE 'Asia/Tokyo')::date) THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF v_offer.performer_id=p_performer_id THEN
      RETURN jsonb_build_object('success',false,'result_code','host_cannot_join');
    END IF;
    IF EXISTS(SELECT 1 FROM public.lesson_applications
      WHERE lesson_offer_id=v_offer.id AND applicant_performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;
    IF EXISTS(SELECT 1 FROM public.same_day_qr_identity_claims
      WHERE case_type='lesson_offer' AND case_id=v_offer.id AND performer_id=p_performer_id) THEN
      RETURN jsonb_build_object('success',false,'result_code','already_joined');
    END IF;

    v_result := public.join_lesson_offer_same_day_qr(v_offer.id,p_performer_id,'同日QRからの直接参加');
    IF NOT COALESCE((v_result->>'success')::boolean,false) THEN
      RETURN jsonb_build_object('success',false,'result_code','join_failed','error',COALESCE(v_result->>'error','レッスンを成立できませんでした'));
    END IF;
    v_source_id := (v_result->>'application_id')::uuid;
    SELECT id INTO v_management_id FROM public.participant_management
    WHERE case_type='lesson_offer' AND source_record_id=v_source_id;
    IF v_management_id IS NULL THEN RAISE EXCEPTION '参加者管理レコードを作成できません'; END IF;
    INSERT INTO public.same_day_qr_identity_claims(case_type,case_id,performer_id,participant_management_id,source_record_id)
    VALUES('lesson_offer',v_offer.id,p_performer_id,v_management_id,v_source_id);

    SELECT u.line_user_id INTO v_teacher_line FROM public.performers p
    JOIN public.users u ON u.id=p.user_id
    WHERE p.id=v_offer.performer_id AND u.account_status='active'
      AND NULLIF(u.line_user_id,'') IS NOT NULL AND u.line_user_id NOT LIKE 'withdrawn:%';
    IF v_teacher_line IS NOT NULL THEN
      INSERT INTO public.line_notification_outbox(event_key,recipient_line_user_id,messages)
      VALUES(
        'same_day_qr_lesson_join:'||v_source_id::text||':teacher',
        v_teacher_line,
        jsonb_build_array(jsonb_build_object('type','text','text',
          'レッスン「'||COALESCE(v_offer.title,'レッスン')||'」に同日QRから参加者が加わり、レッスンが成立しました。'))
      ) ON CONFLICT(event_key) DO NOTHING;
    END IF;
    RETURN jsonb_build_object('success',true,'result_code','confirmed','case_type','lesson_offer','source_record_id',v_source_id,'participant_management_id',v_management_id);
  ELSE
    SELECT * INTO v_request FROM public.performance_requests
    WHERE id=v_token.case_id FOR UPDATE;
    IF NOT FOUND OR v_request.deleted_at IS NOT NULL
       OR v_request.status NOT IN ('open','matched','closed')
       OR v_request.request_type NOT IN ('live','festival','session','rental')
       OR v_request.performance_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF p_band_id IS NOT NULL AND v_request.request_type NOT IN ('live','festival') THEN
      RETURN jsonb_build_object('success',false,'result_code','band_not_allowed');
    END IF;
    IF p_band_id IS NULL THEN
      IF EXISTS(SELECT 1 FROM public.applications WHERE request_id=v_request.id AND performer_id=p_performer_id AND band_id IS NULL) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
      IF EXISTS(SELECT 1 FROM public.same_day_qr_identity_claims
        WHERE case_type='performance_request' AND case_id=v_request.id AND performer_id=p_performer_id) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_joined');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.application_attempts aa
        JOIN public.applications app ON app.id=aa.application_id
        WHERE aa.request_id=v_request.id AND aa.status='pending'
          AND app.status='pending'
          AND p_performer_id=ANY(COALESCE(aa.participant_performer_ids,ARRAY[]::uuid[]))
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
    ELSE
      IF NOT EXISTS(SELECT 1 FROM public.bands b JOIN public.band_members bm ON bm.band_id=b.id
        WHERE b.id=p_band_id AND b.status='active' AND bm.performer_id=p_performer_id
          AND bm.status='active' AND bm.role='leader') THEN
        RETURN jsonb_build_object('success',false,'result_code','band_leader_required');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.applications WHERE request_id=v_request.id AND band_id=p_band_id
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.band_members bm
        JOIN public.same_day_qr_identity_claims qc
          ON qc.case_type='performance_request' AND qc.case_id=v_request.id
         AND qc.performer_id=bm.performer_id
        WHERE bm.band_id=p_band_id AND bm.status='active'
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_joined');
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.application_attempts aa
        JOIN public.applications app ON app.id=aa.application_id
        WHERE aa.request_id=v_request.id AND aa.status='pending'
          AND app.status='pending'
          AND COALESCE(aa.participant_performer_ids,ARRAY[]::uuid[])
              && ARRAY(SELECT bm.performer_id FROM public.band_members bm
                       WHERE bm.band_id=p_band_id AND bm.status='active')
      ) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
    END IF;

    SELECT COALESCE(application_fee_coins,10) INTO v_fee
    FROM public.coin_rate_settings WHERE id=1;
    IF NOT FOUND OR v_fee<1 OR v_fee>1000000 THEN
      RETURN jsonb_build_object('success',false,'result_code','invalid_fee_setting');
    END IF;

    BEGIN
      INSERT INTO public.applications(request_id,performer_id,band_id,message,status,source)
      VALUES(v_request.id,p_performer_id,p_band_id,'同日QRからの直接参加','pending',
        CASE WHEN p_band_id IS NULL THEN 'performer_apply' ELSE 'band_apply' END)
      RETURNING id INTO v_application_id;

      v_attempt_id := gen_random_uuid();
      INSERT INTO public.application_attempts(
        id,application_id,request_id,performer_id,band_id,payer_user_id,
        source,fee_type,fee_amount,fee_due,status,started_at,expires_at
      ) VALUES (
        v_attempt_id,v_application_id,v_request.id,p_performer_id,p_band_id,p_user_id,
        CASE WHEN p_band_id IS NULL THEN 'performer_apply' ELSE 'band_apply' END,
        'application_fee',v_fee,true,'pending',now(),now()+interval '1 hour'
      );

      PERFORM set_config('app.same_day_qr_bypass_capacity','on',true);
      SELECT * INTO v_accept FROM public.accept_application_with_coins(
        v_request.id,v_application_id,(SELECT f.user_id FROM public.facilities f WHERE f.id=v_request.facility_id)
      );
      PERFORM set_config('app.same_day_qr_bypass_capacity','off',true);
      IF NOT COALESCE(v_accept.success,false) THEN
        RAISE EXCEPTION '%',COALESCE(v_accept.error_message,'マッチングを成立できませんでした');
      END IF;

      v_match_id := v_accept.match_id;
      SELECT id,participant_performer_ids INTO v_management_id,v_member_ids
      FROM public.participant_management
      WHERE case_type='performance_request' AND source_record_id=v_match_id;
      IF v_management_id IS NULL THEN RAISE EXCEPTION '参加者管理レコードを作成できません'; END IF;

      INSERT INTO public.same_day_qr_identity_claims(case_type,case_id,performer_id,participant_management_id,source_record_id)
      SELECT 'performance_request',v_request.id,member_id,v_management_id,v_match_id
      FROM unnest(v_member_ids) member_id;

      RETURN jsonb_build_object('success',true,'result_code','confirmed','case_type','performance_request',
        'source_record_id',v_match_id,'match_id',v_match_id,'participant_management_id',v_management_id);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.same_day_qr_bypass_capacity','off',true);
      GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
      RETURN jsonb_build_object('success',false,'result_code','join_failed','error',left(v_error,300));
    END;
  END IF;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.accept_application_with_coins_pre_reward_fee_v48(p_request_id uuid, p_application_id uuid, p_facility_user_id uuid)
 RETURNS TABLE(success boolean, match_id uuid, balance_after integer, error_message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_facility_id uuid;
  v_request_status text;
  v_request_type text;
  v_max_participants integer;
  v_participation_fee integer;
  v_rental_fee integer;
  v_application_performer_id uuid;
  v_application_band_id uuid;
  v_prelock_band_id uuid;
  v_application_status text;
  v_application_source text;
  v_band_status text;
  v_match_id uuid;
  v_participant_count integer := 1;
  v_participant_performer_ids uuid[] := ARRAY[]::uuid[];
  v_active_count bigint := 0;
  v_coin_result record;
  v_idempotency_key text;
  v_event boolean;
  v_first_event_match boolean := false;
  v_facility_balance integer;
  v_attempt public.application_attempts%ROWTYPE;
  v_performer_user_id uuid;
  v_required_application_fee integer := 10;
  v_required_match_fee integer := 100;
  v_rating_multiplier numeric := 1.00;
  v_rating_total bigint := 0;
  v_rating_fee bigint := 0;
  v_invite record;
  v_original_fee record;
  v_refund_key text;
  v_refund_amount integer;
  v_refund_balance integer;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  SELECT pr.facility_id, pr.status, pr.request_type, pr.max_participants,
         pr.participation_fee, pr.rental_fee
  INTO v_facility_id, v_request_status, v_request_type, v_max_participants,
       v_participation_fee, v_rental_fee
  FROM public.performance_requests pr
  JOIN public.facilities f ON f.id = pr.facility_id
  WHERE pr.id = p_request_id AND f.user_id = p_facility_user_id
  FOR UPDATE OF pr;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この案件はこの施設のものではありません'::text;
    RETURN;
  END IF;

  v_event := v_request_type IN ('live', 'festival', 'session', 'rental');
  IF v_event THEN
    IF v_request_status NOT IN ('open', 'matched') AND NOT (v_request_status = 'closed' AND current_setting('app.same_day_qr_bypass_capacity',true) = 'on') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この募集は終了しています'::text;
      RETURN;
    END IF;
  ELSE
    IF v_request_status <> 'open' THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この案件はすでにマッチング済み、または募集終了しています'::text;
      RETURN;
    END IF;
  END IF;

  SELECT a.band_id INTO v_prelock_band_id
  FROM public.applications a
  WHERE a.id = p_application_id AND a.request_id = p_request_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募情報が見つかりません'::text;
    RETURN;
  END IF;

  IF v_prelock_band_id IS NOT NULL THEN
    SELECT b.status INTO v_band_status
    FROM public.bands b WHERE b.id = v_prelock_band_id FOR UPDATE;
    IF NOT FOUND OR v_band_status <> 'active' THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'このバンドは現在活動していません'::text;
      RETURN;
    END IF;
  END IF;

  SELECT a.performer_id, a.status, a.band_id, a.source
  INTO v_application_performer_id, v_application_status, v_application_band_id, v_application_source
  FROM public.applications a
  WHERE a.id = p_application_id AND a.request_id = p_request_id
  FOR UPDATE OF a;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募情報が見つかりません'::text;
    RETURN;
  END IF;
  IF v_application_band_id IS DISTINCT FROM v_prelock_band_id THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募情報が更新されています。もう一度確認してください'::text;
    RETURN;
  END IF;
  IF v_application_status <> 'pending' THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この応募はすでに処理されています'::text;
    RETURN;
  END IF;

  SELECT * INTO v_attempt
  FROM public.application_attempts aa
  WHERE aa.application_id = p_application_id AND aa.status = 'pending'
  ORDER BY aa.started_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募試行情報が見つかりません。運営にお問い合わせください'::text;
    RETURN;
  END IF;

  IF v_attempt.expires_at <= now() THEN
    UPDATE public.application_attempts SET status = 'expired', updated_at = now() WHERE id = v_attempt.id;
    UPDATE public.applications SET status = 'rejected' WHERE id = p_application_id AND status = 'pending';
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募期限の7日間が経過しています'::text;
    RETURN;
  END IF;

  IF v_application_source NOT IN ('performer_apply', 'band_apply')
     OR v_attempt.fee_type <> 'application_fee'
     OR v_attempt.source IS DISTINCT FROM v_application_source THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募の課金情報が一致しません'::text;
    RETURN;
  END IF;

  SELECT p.user_id INTO v_performer_user_id FROM public.performers p WHERE p.id = v_application_performer_id;
  IF NOT FOUND OR v_attempt.payer_user_id IS DISTINCT FROM v_performer_user_id THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募者の課金ユーザーを確認できません'::text;
    RETURN;
  END IF;

  SELECT COALESCE(s.application_fee_coins, 10), COALESCE(s.match_fee_coins, 100), COALESCE(s.rating_match_fee_multiplier, 1.00)
  INTO v_required_application_fee, v_required_match_fee, v_rating_multiplier
  FROM public.coin_rate_settings s WHERE s.id = 1;
  IF v_required_application_fee < 1 OR v_required_application_fee > 1000000
     OR v_required_match_fee < 1 OR v_required_match_fee > 1000000
     OR v_rating_multiplier < 0 OR v_rating_multiplier > 100
     OR v_attempt.fee_amount < 1 OR v_attempt.fee_amount > 1000000 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '手数料設定が不正です'::text;
    RETURN;
  END IF;

  IF v_attempt.participant_snapshot_available IS DISTINCT FROM true
     OR COALESCE(cardinality(v_attempt.participant_performer_ids), 0) < 1 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募時の参加者スナップショットがないため採用できません。応募を再確認してください'::text;
    RETURN;
  END IF;
  IF v_attempt.band_id IS DISTINCT FROM v_application_band_id
     OR v_attempt.performer_id IS DISTINCT FROM v_application_performer_id THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募試行と応募内容が一致しません'::text;
    RETURN;
  END IF;
  IF v_application_band_id IS NOT NULL AND v_attempt.band_snapshot_available IS DISTINCT FROM true THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募時のバンド情報がないため採用できません'::text;
    RETURN;
  END IF;

  v_participant_performer_ids := v_attempt.participant_performer_ids;
  v_participant_count := cardinality(v_participant_performer_ids);
  IF EXISTS (
    SELECT 1 FROM unnest(v_participant_performer_ids) AS participant(performer_id)
    JOIN public.performers p ON p.id = participant.performer_id
    WHERE p.user_id = p_facility_user_id
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '施設と同じユーザーが応募者に含まれるためマッチングできません'::text;
    RETURN;
  END IF;

  IF v_application_band_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.matches m WHERE m.request_id = p_request_id AND m.band_id = v_application_band_id AND m.status = 'active') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'このバンドはすでにマッチング済みです'::text;
      RETURN;
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.matches m WHERE m.request_id = p_request_id AND m.performer_id = v_application_performer_id AND m.band_id IS NULL AND m.status = 'active') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この演奏者はすでにマッチング済みです'::text;
      RETURN;
    END IF;
  END IF;

  IF v_application_band_id IS NOT NULL THEN
    SELECT COALESCE(SUM(r.rating), 0)::bigint INTO v_rating_total
    FROM public.reviews r WHERE r.rating_target_band_id = v_application_band_id;
  ELSE
    SELECT COALESCE(SUM(r.rating), 0)::bigint INTO v_rating_total
    FROM public.reviews r WHERE r.reviewee_id = v_performer_user_id AND r.rating_target_band_id IS NULL;
  END IF;
  v_rating_fee := CEIL(v_rating_total * v_rating_multiplier);
  IF v_rating_fee > 2147483647 - v_required_match_fee THEN
    RAISE EXCEPTION '評価連動手数料が上限を超えています。管理者にお問い合わせください';
  END IF;
  v_required_match_fee := v_required_match_fee + v_rating_fee::integer;
  IF v_event AND current_setting('app.same_day_qr_bypass_capacity',true) IS DISTINCT FROM 'on' THEN
    SELECT CASE WHEN v_request_type = 'rental' THEN COALESCE(SUM(m.participant_count), 0)::bigint ELSE count(*)::bigint END
    INTO v_active_count FROM public.matches m
    WHERE m.request_id = p_request_id AND m.status = 'active' AND m.performance_status IS DISTINCT FROM 'cancelled';
    IF v_max_participants IS NOT NULL THEN
      IF v_active_count >= v_max_participants THEN
        UPDATE public.performance_requests SET status = 'matched' WHERE id = p_request_id;
        RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '募集定員に達しています'::text;
        RETURN;
      END IF;
      IF v_active_count + (CASE WHEN v_request_type = 'rental' THEN v_participant_count ELSE 1 END) > v_max_participants THEN
        RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '今回の応募人数では募集定員を超えるため採用できません'::text;
        RETURN;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.matches (request_id, application_id, performer_id, band_id, status, completion_fee_eligible, participant_count, participant_performer_ids)
  VALUES (p_request_id, p_application_id, v_application_performer_id, v_application_band_id, 'active', true, v_participant_count, v_participant_performer_ids)
  RETURNING id INTO v_match_id;

  IF v_attempt.fee_due THEN
    SELECT * INTO v_coin_result FROM public.spend_coins(
      v_attempt.payer_user_id, v_attempt.fee_amount, 'application_fee',
      CASE WHEN v_application_band_id IS NOT NULL THEN 'バンド応募マッチング成立手数料' ELSE '演奏案件応募マッチング成立手数料' END,
      'application_match_fee:' || v_attempt.id::text, p_request_id, p_application_id, v_match_id
    );
    IF NOT COALESCE(v_coin_result.success, false) THEN
      RAISE EXCEPTION '演奏者のコイン残高が不足しています。コイン不足のためマッチングできません: %', COALESCE(v_coin_result.error_message, '残高不足');
    END IF;
  END IF;

  UPDATE public.applications SET status = 'accepted' WHERE id = p_application_id;
  UPDATE public.application_attempts
  SET status = 'matched', matched_at = now(), match_id = v_match_id,
      fee_charged_at = CASE WHEN fee_due THEN now() ELSE fee_charged_at END, updated_at = now()
  WHERE id = v_attempt.id;


  IF v_event THEN
    -- QR authorization bypasses only capacity enforcement; event-level fees remain unchanged.
    IF current_setting('app.same_day_qr_bypass_capacity',true) IS DISTINCT FROM 'on' THEN
      SELECT CASE WHEN v_request_type = 'rental' THEN COALESCE(SUM(m.participant_count), 0)::bigint ELSE count(*)::bigint END
      INTO v_active_count FROM public.matches m
      WHERE m.request_id = p_request_id AND m.status = 'active' AND m.performance_status IS DISTINCT FROM 'cancelled';
      IF v_max_participants IS NOT NULL AND v_active_count >= v_max_participants THEN
        UPDATE public.performance_requests SET status = 'matched' WHERE id = p_request_id;
      END IF;
    END IF;

    SELECT NOT EXISTS (SELECT 1 FROM public.coin_transactions ct WHERE ct.request_id = p_request_id AND ct.idempotency_key = 'event_match_fee:' || p_request_id::text)
    INTO v_first_event_match;
    IF v_first_event_match THEN
      SELECT * INTO v_coin_result FROM public.spend_coins(
        p_facility_user_id, v_required_match_fee, 'match_fee', 'イベント・レンタル初回マッチング成立手数料',
        'event_match_fee:' || p_request_id::text, p_request_id, p_application_id, v_match_id
      );
      IF NOT COALESCE(v_coin_result.success, false) THEN
        RAISE EXCEPTION '施設のコイン残高が不足しています。コイン不足のためマッチングできません: %', COALESCE(v_coin_result.error_message, '残高不足');
      END IF;
    END IF;
  ELSE
    FOR v_invite IN
      SELECT a.id, a.request_id, a.performer_id FROM public.applications a
      WHERE a.request_id = p_request_id AND a.status = 'pending' AND a.id <> p_application_id AND a.source = 'facility_invite'
      ORDER BY a.id FOR UPDATE OF a
    LOOP
      SELECT ct.user_id, ct.amount INTO v_original_fee
      FROM public.coin_transactions ct
      WHERE ct.idempotency_key = 'direct_invite_fee:' || v_invite.request_id::text || ':' || v_invite.performer_id::text
        AND ct.transaction_type = 'direct_invite_fee' AND ct.amount < 0
        AND ct.request_id = v_invite.request_id AND ct.application_id = v_invite.id;
      IF NOT FOUND THEN CONTINUE; END IF;

      v_refund_key := 'direct_invite_refund:' || v_invite.id::text;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_refund_key, 0));
      IF EXISTS (SELECT 1 FROM public.coin_transactions ct WHERE ct.idempotency_key = v_refund_key) THEN CONTINUE; END IF;

      v_refund_amount := -v_original_fee.amount;
      SELECT u.coin_balance INTO v_refund_balance FROM public.users u WHERE u.id = v_original_fee.user_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '直接依頼の返金先ユーザーが見つかりません。応募ID: %', v_invite.id; END IF;

      UPDATE public.users SET coin_balance = coin_balance + v_refund_amount
      WHERE id = v_original_fee.user_id RETURNING coin_balance INTO v_refund_balance;
      INSERT INTO public.coin_transactions (user_id, amount, transaction_type, description, balance_after, request_id, application_id, match_id, created_by_user_id, idempotency_key)
      VALUES (v_original_fee.user_id, v_refund_amount, 'admin_adjustment', '直接依頼の自動却下による手数料返金', v_refund_balance, v_invite.request_id, v_invite.id, NULL, v_original_fee.user_id, v_refund_key);
    END LOOP;

    UPDATE public.applications SET status = 'rejected' WHERE request_id = p_request_id AND status = 'pending' AND id <> p_application_id;
    UPDATE public.performance_requests SET status = 'matched' WHERE id = p_request_id;
    v_idempotency_key := 'match_fee_attempt:' || v_attempt.id::text;
    SELECT * INTO v_coin_result FROM public.spend_coins(
      p_facility_user_id, v_required_match_fee, 'match_fee', 'マッチング成立手数料',
      v_idempotency_key, p_request_id, p_application_id, v_match_id
    );
    IF NOT COALESCE(v_coin_result.success, false) THEN
      RAISE EXCEPTION '施設のコイン残高が不足しています。コイン不足のためマッチングできません: %', COALESCE(v_coin_result.error_message, '残高不足');
    END IF;
  END IF;

  SELECT u.coin_balance INTO v_facility_balance FROM public.users u WHERE u.id = p_facility_user_id;
  RETURN QUERY SELECT true, v_match_id, v_facility_balance, NULL::text;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.accept_application_with_coins_pre_reward_fee_v48(p_request_id uuid, p_application_id uuid, p_facility_user_id uuid)
 RETURNS TABLE(success boolean, match_id uuid, balance_after integer, error_message text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_facility_id uuid;
  v_request_status text;
  v_request_type text;
  v_max_participants integer;
  v_participation_fee integer;
  v_rental_fee integer;
  v_application_performer_id uuid;
  v_application_band_id uuid;
  v_prelock_band_id uuid;
  v_application_status text;
  v_application_source text;
  v_band_status text;
  v_match_id uuid;
  v_participant_count integer := 1;
  v_participant_performer_ids uuid[] := ARRAY[]::uuid[];
  v_active_count bigint := 0;
  v_coin_result record;
  v_idempotency_key text;
  v_event boolean;
  v_first_event_match boolean := false;
  v_facility_balance integer;
  v_attempt public.application_attempts%ROWTYPE;
  v_performer_user_id uuid;
  v_required_application_fee integer := 10;
  v_required_match_fee integer := 100;
  v_rating_multiplier numeric := 1.00;
  v_rating_total bigint := 0;
  v_rating_fee bigint := 0;
  v_invite record;
  v_original_fee record;
  v_refund_key text;
  v_refund_amount integer;
  v_refund_balance integer;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  SELECT pr.facility_id, pr.status, pr.request_type, pr.max_participants,
         pr.participation_fee, pr.rental_fee
  INTO v_facility_id, v_request_status, v_request_type, v_max_participants,
       v_participation_fee, v_rental_fee
  FROM public.performance_requests pr
  JOIN public.facilities f ON f.id = pr.facility_id
  WHERE pr.id = p_request_id AND f.user_id = p_facility_user_id
  FOR UPDATE OF pr;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この案件はこの施設のものではありません'::text;
    RETURN;
  END IF;

  v_event := v_request_type IN ('live', 'festival', 'session', 'rental');
  IF v_event THEN
    IF v_request_status NOT IN ('open', 'matched') AND NOT (v_request_status = 'closed' AND current_setting('app.same_day_qr_bypass_capacity',true) = 'on') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この募集は終了しています'::text;
      RETURN;
    END IF;
  ELSE
    IF v_request_status <> 'open' THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この案件はすでにマッチング済み、または募集終了しています'::text;
      RETURN;
    END IF;
  END IF;

  SELECT a.band_id INTO v_prelock_band_id
  FROM public.applications a
  WHERE a.id = p_application_id AND a.request_id = p_request_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募情報が見つかりません'::text;
    RETURN;
  END IF;

  IF v_prelock_band_id IS NOT NULL THEN
    SELECT b.status INTO v_band_status
    FROM public.bands b WHERE b.id = v_prelock_band_id FOR UPDATE;
    IF NOT FOUND OR v_band_status <> 'active' THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'このバンドは現在活動していません'::text;
      RETURN;
    END IF;
  END IF;

  SELECT a.performer_id, a.status, a.band_id, a.source
  INTO v_application_performer_id, v_application_status, v_application_band_id, v_application_source
  FROM public.applications a
  WHERE a.id = p_application_id AND a.request_id = p_request_id
  FOR UPDATE OF a;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募情報が見つかりません'::text;
    RETURN;
  END IF;
  IF v_application_band_id IS DISTINCT FROM v_prelock_band_id THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募情報が更新されています。もう一度確認してください'::text;
    RETURN;
  END IF;
  IF v_application_status <> 'pending' THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この応募はすでに処理されています'::text;
    RETURN;
  END IF;

  SELECT * INTO v_attempt
  FROM public.application_attempts aa
  WHERE aa.application_id = p_application_id AND aa.status = 'pending'
  ORDER BY aa.started_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募試行情報が見つかりません。運営にお問い合わせください'::text;
    RETURN;
  END IF;

  IF v_attempt.expires_at <= now() THEN
    UPDATE public.application_attempts SET status = 'expired', updated_at = now() WHERE id = v_attempt.id;
    UPDATE public.applications SET status = 'rejected' WHERE id = p_application_id AND status = 'pending';
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募期限の7日間が経過しています'::text;
    RETURN;
  END IF;

  IF v_application_source NOT IN ('performer_apply', 'band_apply')
     OR v_attempt.fee_type <> 'application_fee'
     OR v_attempt.source IS DISTINCT FROM v_application_source THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募の課金情報が一致しません'::text;
    RETURN;
  END IF;

  SELECT p.user_id INTO v_performer_user_id FROM public.performers p WHERE p.id = v_application_performer_id;
  IF NOT FOUND OR v_attempt.payer_user_id IS DISTINCT FROM v_performer_user_id THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募者の課金ユーザーを確認できません'::text;
    RETURN;
  END IF;

  SELECT COALESCE(s.application_fee_coins, 10), COALESCE(s.match_fee_coins, 100), COALESCE(s.rating_match_fee_multiplier, 1.00)
  INTO v_required_application_fee, v_required_match_fee, v_rating_multiplier
  FROM public.coin_rate_settings s WHERE s.id = 1;
  IF v_required_application_fee < 1 OR v_required_application_fee > 1000000
     OR v_required_match_fee < 1 OR v_required_match_fee > 1000000
     OR v_rating_multiplier < 0 OR v_rating_multiplier > 100
     OR v_attempt.fee_amount < 1 OR v_attempt.fee_amount > 1000000 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '手数料設定が不正です'::text;
    RETURN;
  END IF;

  IF v_attempt.participant_snapshot_available IS DISTINCT FROM true
     OR COALESCE(cardinality(v_attempt.participant_performer_ids), 0) < 1 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募時の参加者スナップショットがないため採用できません。応募を再確認してください'::text;
    RETURN;
  END IF;
  IF v_attempt.band_id IS DISTINCT FROM v_application_band_id
     OR v_attempt.performer_id IS DISTINCT FROM v_application_performer_id THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募試行と応募内容が一致しません'::text;
    RETURN;
  END IF;
  IF v_application_band_id IS NOT NULL AND v_attempt.band_snapshot_available IS DISTINCT FROM true THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '応募時のバンド情報がないため採用できません'::text;
    RETURN;
  END IF;

  v_participant_performer_ids := v_attempt.participant_performer_ids;
  v_participant_count := cardinality(v_participant_performer_ids);
  IF EXISTS (
    SELECT 1 FROM unnest(v_participant_performer_ids) AS participant(performer_id)
    JOIN public.performers p ON p.id = participant.performer_id
    WHERE p.user_id = p_facility_user_id
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '施設と同じユーザーが応募者に含まれるためマッチングできません'::text;
    RETURN;
  END IF;

  IF v_application_band_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.matches m WHERE m.request_id = p_request_id AND m.band_id = v_application_band_id AND m.status = 'active') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'このバンドはすでにマッチング済みです'::text;
      RETURN;
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.matches m WHERE m.request_id = p_request_id AND m.performer_id = v_application_performer_id AND m.band_id IS NULL AND m.status = 'active') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::integer, 'この演奏者はすでにマッチング済みです'::text;
      RETURN;
    END IF;
  END IF;

  IF v_application_band_id IS NOT NULL THEN
    SELECT COALESCE(SUM(r.rating), 0)::bigint INTO v_rating_total
    FROM public.reviews r WHERE r.rating_target_band_id = v_application_band_id;
  ELSE
    SELECT COALESCE(SUM(r.rating), 0)::bigint INTO v_rating_total
    FROM public.reviews r WHERE r.reviewee_id = v_performer_user_id AND r.rating_target_band_id IS NULL;
  END IF;
  v_rating_fee := CEIL(v_rating_total * v_rating_multiplier);
  IF v_rating_fee > 2147483647 - v_required_match_fee THEN
    RAISE EXCEPTION '評価連動手数料が上限を超えています。管理者にお問い合わせください';
  END IF;
  v_required_match_fee := v_required_match_fee + v_rating_fee::integer;
  IF v_event AND current_setting('app.same_day_qr_bypass_capacity',true) IS DISTINCT FROM 'on' THEN
    SELECT CASE WHEN v_request_type = 'rental' THEN COALESCE(SUM(m.participant_count), 0)::bigint ELSE count(*)::bigint END
    INTO v_active_count FROM public.matches m
    WHERE m.request_id = p_request_id AND m.status = 'active' AND m.performance_status IS DISTINCT FROM 'cancelled';
    IF v_max_participants IS NOT NULL THEN
      IF v_active_count >= v_max_participants THEN
        UPDATE public.performance_requests SET status = 'matched' WHERE id = p_request_id;
        RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '募集定員に達しています'::text;
        RETURN;
      END IF;
      IF v_active_count + (CASE WHEN v_request_type = 'rental' THEN v_participant_count ELSE 1 END) > v_max_participants THEN
        RETURN QUERY SELECT false, NULL::uuid, NULL::integer, '今回の応募人数では募集定員を超えるため採用できません'::text;
        RETURN;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.matches (request_id, application_id, performer_id, band_id, status, completion_fee_eligible, participant_count, participant_performer_ids)
  VALUES (p_request_id, p_application_id, v_application_performer_id, v_application_band_id, 'active', true, v_participant_count, v_participant_performer_ids)
  RETURNING id INTO v_match_id;

  IF v_attempt.fee_due THEN
    SELECT * INTO v_coin_result FROM public.spend_coins(
      v_attempt.payer_user_id, v_attempt.fee_amount, 'application_fee',
      CASE WHEN v_application_band_id IS NOT NULL THEN 'バンド応募マッチング成立手数料' ELSE '演奏案件応募マッチング成立手数料' END,
      'application_match_fee:' || v_attempt.id::text, p_request_id, p_application_id, v_match_id
    );
    IF NOT COALESCE(v_coin_result.success, false) THEN
      RAISE EXCEPTION '演奏者のコイン残高が不足しています。コイン不足のためマッチングできません: %', COALESCE(v_coin_result.error_message, '残高不足');
    END IF;
  END IF;

  UPDATE public.applications SET status = 'accepted' WHERE id = p_application_id;
  UPDATE public.application_attempts
  SET status = 'matched', matched_at = now(), match_id = v_match_id,
      fee_charged_at = CASE WHEN fee_due THEN now() ELSE fee_charged_at END, updated_at = now()
  WHERE id = v_attempt.id;


  IF v_event THEN
    -- QR authorization bypasses only capacity enforcement; event-level fees remain unchanged.
    IF current_setting('app.same_day_qr_bypass_capacity',true) IS DISTINCT FROM 'on' THEN
      SELECT CASE WHEN v_request_type = 'rental' THEN COALESCE(SUM(m.participant_count), 0)::bigint ELSE count(*)::bigint END
      INTO v_active_count FROM public.matches m
      WHERE m.request_id = p_request_id AND m.status = 'active' AND m.performance_status IS DISTINCT FROM 'cancelled';
      IF v_max_participants IS NOT NULL AND v_active_count >= v_max_participants THEN
        UPDATE public.performance_requests SET status = 'matched' WHERE id = p_request_id;
      END IF;
    END IF;

    SELECT NOT EXISTS (SELECT 1 FROM public.coin_transactions ct WHERE ct.request_id = p_request_id AND ct.idempotency_key = 'event_match_fee:' || p_request_id::text)
    INTO v_first_event_match;
    IF v_first_event_match THEN
      SELECT * INTO v_coin_result FROM public.spend_coins(
        p_facility_user_id, v_required_match_fee, 'match_fee', 'イベント・レンタル初回マッチング成立手数料',
        'event_match_fee:' || p_request_id::text, p_request_id, p_application_id, v_match_id
      );
      IF NOT COALESCE(v_coin_result.success, false) THEN
        RAISE EXCEPTION '施設のコイン残高が不足しています。コイン不足のためマッチングできません: %', COALESCE(v_coin_result.error_message, '残高不足');
      END IF;
    END IF;
  ELSE
    FOR v_invite IN
      SELECT a.id, a.request_id, a.performer_id FROM public.applications a
      WHERE a.request_id = p_request_id AND a.status = 'pending' AND a.id <> p_application_id AND a.source = 'facility_invite'
      ORDER BY a.id FOR UPDATE OF a
    LOOP
      SELECT ct.user_id, ct.amount INTO v_original_fee
      FROM public.coin_transactions ct
      WHERE ct.idempotency_key = 'direct_invite_fee:' || v_invite.request_id::text || ':' || v_invite.performer_id::text
        AND ct.transaction_type = 'direct_invite_fee' AND ct.amount < 0
        AND ct.request_id = v_invite.request_id AND ct.application_id = v_invite.id;
      IF NOT FOUND THEN CONTINUE; END IF;

      v_refund_key := 'direct_invite_refund:' || v_invite.id::text;
      PERFORM pg_advisory_xact_lock(hashtextextended(v_refund_key, 0));
      IF EXISTS (SELECT 1 FROM public.coin_transactions ct WHERE ct.idempotency_key = v_refund_key) THEN CONTINUE; END IF;

      v_refund_amount := -v_original_fee.amount;
      SELECT u.coin_balance INTO v_refund_balance FROM public.users u WHERE u.id = v_original_fee.user_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION '直接依頼の返金先ユーザーが見つかりません。応募ID: %', v_invite.id; END IF;

      UPDATE public.users SET coin_balance = coin_balance + v_refund_amount
      WHERE id = v_original_fee.user_id RETURNING coin_balance INTO v_refund_balance;
      INSERT INTO public.coin_transactions (user_id, amount, transaction_type, description, balance_after, request_id, application_id, match_id, created_by_user_id, idempotency_key)
      VALUES (v_original_fee.user_id, v_refund_amount, 'admin_adjustment', '直接依頼の自動却下による手数料返金', v_refund_balance, v_invite.request_id, v_invite.id, NULL, v_original_fee.user_id, v_refund_key);
    END LOOP;

    UPDATE public.applications SET status = 'rejected' WHERE request_id = p_request_id AND status = 'pending' AND id <> p_application_id;
    UPDATE public.performance_requests SET status = 'matched' WHERE id = p_request_id;
    v_idempotency_key := 'match_fee_attempt:' || v_attempt.id::text;
    SELECT * INTO v_coin_result FROM public.spend_coins(
      p_facility_user_id, v_required_match_fee, 'match_fee', 'マッチング成立手数料',
      v_idempotency_key, p_request_id, p_application_id, v_match_id
    );
    IF NOT COALESCE(v_coin_result.success, false) THEN
      RAISE EXCEPTION '施設のコイン残高が不足しています。コイン不足のためマッチングできません: %', COALESCE(v_coin_result.error_message, '残高不足');
    END IF;
  END IF;

  SELECT u.coin_balance INTO v_facility_balance FROM public.users u WHERE u.id = p_facility_user_id;
  RETURN QUERY SELECT true, v_match_id, v_facility_balance, NULL::text;
END;
$function$
;

REVOKE ALL ON FUNCTION public.issue_same_day_qr_token(text,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.revoke_same_day_qr_token(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.join_lesson_offer_same_day_qr(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_same_day_qr_token(text,uuid,text,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.revoke_same_day_qr_token(text,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_lesson_offer_same_day_qr(uuid,uuid,text) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_match_with_notification_outbox(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cancel_live_event_participation(uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.cancel_lesson_application_with_refund(uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.join_live_event(uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.join_same_day_qr(text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_match_with_notification_outbox(uuid,uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_live_event_participation(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_lesson_application_with_refund(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_live_event(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_same_day_qr(text,uuid,uuid,uuid) TO service_role;

COMMIT;
