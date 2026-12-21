-- Convert the live-event host fee's JPY-equivalent amount into coins using the current purchase rate.
CREATE OR REPLACE FUNCTION public.finalize_live_event(p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_event public.live_events%ROWTYPE;
  v_host_user_id uuid;
  v_audience_count integer;
  v_base_amount_yen bigint;
  v_fee_percent numeric(5,2);
  v_yen_per_coin integer;
  v_fee_coins integer;
  v_fee_key text;
  v_charge record;
  v_transaction_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  SELECT * INTO v_event FROM public.live_events WHERE id=p_event_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'result_code','not_found'); END IF;
  IF EXISTS (SELECT 1 FROM public.live_event_settlements WHERE live_event_id=v_event.id) THEN
    RETURN jsonb_build_object('success',true,'status','completed','already_settled',true);
  END IF;
  IF v_event.status='cancelled' THEN
    RETURN jsonb_build_object('success',true,'status','cancelled','already_cancelled',true);
  END IF;
  IF v_event.status NOT IN ('open','closed') THEN
    RETURN jsonb_build_object('success',false,'result_code','invalid_status');
  END IF;
  IF ((v_event.event_date + v_event.end_time) AT TIME ZONE 'Asia/Tokyo') > now() THEN
    RETURN jsonb_build_object('success',false,'result_code','not_due');
  END IF;

  SELECT count(*)::integer INTO v_audience_count
  FROM public.live_event_participants
  WHERE live_event_id=v_event.id AND status='confirmed';

  IF v_audience_count < v_event.min_participants THEN
    UPDATE public.live_events SET status='cancelled',updated_at=now() WHERE id=v_event.id;
    UPDATE public.live_event_participants SET status='cancelled',cancelled_at=now()
    WHERE live_event_id=v_event.id AND status='confirmed';
    RETURN jsonb_build_object('success',true,'status','cancelled','result_code','minimum_not_met','audience_count',v_audience_count);
  END IF;

  SELECT p.user_id INTO v_host_user_id
  FROM public.performers p WHERE p.id=v_event.host_performer_id;
  IF v_host_user_id IS NULL THEN
    RETURN jsonb_build_object('success',false,'result_code','host_not_found');
  END IF;
  SELECT s.completion_fee_percent, s.coin_purchase_yen_per_coin
    INTO v_fee_percent, v_yen_per_coin
  FROM public.coin_rate_settings s WHERE s.id=1;
  IF NOT FOUND OR v_fee_percent IS NULL OR v_fee_percent<0 OR v_fee_percent>100
     OR v_yen_per_coin IS NULL OR v_yen_per_coin<1 THEN
    RETURN jsonb_build_object('success',false,'result_code','invalid_fee_setting');
  END IF;

  v_base_amount_yen := v_audience_count::bigint * v_event.spectator_fee_yen_per_person::bigint;
  -- The percentage is applied to the total spectator fee in JPY, then converted
  -- to coins at the current shared purchase rate. Round up so fractional coins
  -- never undercharge the host.
  v_fee_coins := CEIL(v_base_amount_yen * v_fee_percent / (100.0 * v_yen_per_coin))::integer;
  v_fee_key := 'live_event_host_fee:' || v_event.id::text;

  IF v_fee_coins > 0 THEN
    SELECT * INTO v_charge FROM public.spend_coins(
      v_host_user_id, v_fee_coins, 'event_participation_fee',
      '主催ライブ観客料金の手数料（観客 ' || v_audience_count::text ||
      '人、1人 ' || v_event.spectator_fee_yen_per_person::text ||
      '円、料率 ' || v_fee_percent::text || '%、1コイン ' || v_yen_per_coin::text || '円換算）',
      v_fee_key, NULL, NULL, NULL
    );
    IF NOT COALESCE(v_charge.success,false) THEN
      RETURN jsonb_build_object('success',false,'result_code','insufficient_balance',
        'error_message',COALESCE(v_charge.error_message,'コイン残高が不足しています'));
    END IF;
    SELECT id INTO v_transaction_id FROM public.coin_transactions WHERE idempotency_key=v_fee_key;
    IF v_transaction_id IS NULL THEN
      RAISE EXCEPTION 'Live event fee coin transaction missing for event %', v_event.id;
    END IF;
  END IF;

  INSERT INTO public.live_event_settlements (
    live_event_id,host_user_id,confirmed_audience_count,spectator_fee_yen_per_person,
    base_amount_yen,fee_percent,fee_amount_coins,coin_transaction_id
  ) VALUES (
    v_event.id,v_host_user_id,v_audience_count,v_event.spectator_fee_yen_per_person,
    v_base_amount_yen,v_fee_percent,v_fee_coins,v_transaction_id
  );
  UPDATE public.live_events SET status='completed',completed_at=now(),updated_at=now()
  WHERE id=v_event.id;
  RETURN jsonb_build_object('success',true,'status','completed','audience_count',v_audience_count,
    'base_amount_yen',v_base_amount_yen,'fee_percent',v_fee_percent,
    'yen_per_coin',v_yen_per_coin,'fee_amount_yen',CEIL(v_base_amount_yen * v_fee_percent / 100.0)::bigint,
    'fee_amount_coins',v_fee_coins);
END;
$function$;
REVOKE ALL ON FUNCTION public.finalize_live_event(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_live_event(uuid) TO service_role;