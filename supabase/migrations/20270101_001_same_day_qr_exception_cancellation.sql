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
$function$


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
                                                                                                                                                                                                                    END $function$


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
$function$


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
                                                                                                                                                                                            END $function$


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
       OR v_request.request_type NOT IN ('live','festival','session','rental') THEN
      RETURN jsonb_build_object('success',false,'result_code','case_unavailable');
    END IF;
    IF p_band_id IS NOT NULL AND v_request.request_type NOT IN ('live','festival') THEN
      RETURN jsonb_build_object('success',false,'result_code','band_not_allowed');
    END IF;
    IF p_band_id IS NULL THEN
      IF EXISTS(SELECT 1 FROM public.applications WHERE request_id=v_request.id AND performer_id=p_performer_id AND band_id IS NULL) THEN
        RETURN jsonb_build_object('success',false,'result_code','already_applied');
      END IF;
    ELSE
      IF NOT EXISTS(SELECT 1 FROM public.bands b JOIN public.band_members bm ON bm.band_id=b.id
        WHERE b.id=p_band_id AND b.status='active' AND bm.performer_id=p_performer_id
          AND bm.status='active' AND bm.role='leader') THEN
        RETURN jsonb_build_object('success',false,'result_code','band_leader_required');
      END IF;
      IF EXISTS(SELECT 1 FROM public.applications WHERE request_id=v_request.id AND band_id=p_band_id) THEN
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


CREATE OR REPLACE FUNCTION public.prevent_same_day_qr_rejoin()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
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
$function$;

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


CREATE OR REPLACE FUNCTION public.cancel_same_day_qr_participation(
  p_case_type text,p_case_id uuid,p_participant_management_id uuid,
  p_actor_user_id uuid,p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_pm public.participant_management%ROWTYPE;
  v_request public.performance_requests%ROWTYPE;
  v_event public.live_events%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_facility_id uuid;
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
    SELECT f.id INTO v_facility_id FROM public.facilities f
    WHERE f.id=v_request.facility_id AND f.user_id=p_actor_user_id;
    IF v_facility_id IS NULL THEN RETURN jsonb_build_object('success',false,'errorMessage','主催施設のみキャンセルできます'); END IF;

    v_result := public.cancel_match_with_notification_outbox(
      v_pm.source_record_id,v_facility_id,p_actor_user_id,'facility'
    );
    IF COALESCE((v_result->>'success')::boolean,false) IS NOT TRUE THEN RETURN v_result; END IF;

    IF v_reason IS NOT NULL THEN
      UPDATE public.line_notification_outbox
      SET messages=jsonb_build_array(jsonb_build_object(
        'type','text','text',COALESCE(messages->0->>'text','')||E'\nキャンセル理由：'||v_reason
      ))
      WHERE event_key LIKE 'match_cancelled:'||v_pm.source_record_id::text||':'||p_actor_user_id::text||':%';
    END IF;

  ELSIF p_case_type='lesson_offer' THEN
    SELECT * INTO v_offer FROM public.lesson_offers WHERE id=p_case_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン募集が見つかりません'); END IF;
    SELECT p.id,p.user_id INTO v_host_performer_id,v_host_user_id
    FROM public.performers p WHERE p.id=v_offer.performer_id;
    IF v_host_user_id IS DISTINCT FROM p_actor_user_id THEN
      RETURN jsonb_build_object('success',false,'errorMessage','講師のみキャンセルできます');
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
    IF v_host_user_id IS DISTINCT FROM p_actor_user_id THEN
      RETURN jsonb_build_object('success',false,'errorMessage','主催者のみキャンセルできます');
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
  RETURN jsonb_build_object(
    'success',true,'participantManagementId',v_pm.id,
    'refundAmount',COALESCE((v_result->>'refundAmount')::integer,0)
  );
END;
$function$;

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
       OR v_request.request_type NOT IN ('live','festival','session','rental') THEN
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
