-- Add host-paid spectator fee settlement for performer-hosted live events.
BEGIN;
ALTER TABLE public.live_events
  ADD COLUMN IF NOT EXISTS spectator_fee_yen_per_person integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;
-- Production has no NULL end_time rows; all new events must provide one.
ALTER TABLE public.live_events ALTER COLUMN end_time SET NOT NULL;
ALTER TABLE public.live_events
  ADD CONSTRAINT live_events_spectator_fee_yen_check
  CHECK (spectator_fee_yen_per_person BETWEEN 0 AND 1000000);
ALTER TABLE public.live_events DROP CONSTRAINT IF EXISTS live_events_check;
ALTER TABLE public.live_events
  ADD CONSTRAINT live_events_end_time_after_start_check CHECK (end_time > start_time);

CREATE TABLE IF NOT EXISTS public.live_event_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  live_event_id uuid NOT NULL UNIQUE REFERENCES public.live_events(id) ON DELETE RESTRICT,
  host_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  confirmed_audience_count integer NOT NULL CHECK (confirmed_audience_count >= 0),
  spectator_fee_yen_per_person integer NOT NULL CHECK (spectator_fee_yen_per_person BETWEEN 0 AND 1000000),
  base_amount_yen bigint NOT NULL CHECK (base_amount_yen >= 0),
  fee_percent numeric(5,2) NOT NULL CHECK (fee_percent >= 0 AND fee_percent <= 100),
  fee_amount_coins integer NOT NULL CHECK (fee_amount_coins >= 0),
  coin_transaction_id uuid REFERENCES public.coin_transactions(id) ON DELETE RESTRICT,
  settled_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.live_event_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.live_event_settlements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.live_event_settlements TO service_role;
CREATE INDEX IF NOT EXISTS idx_live_events_due_settlement
  ON public.live_events(event_date, end_time) WHERE status IN ('open','closed');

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
  SELECT s.completion_fee_percent INTO v_fee_percent
  FROM public.coin_rate_settings s WHERE s.id=1;
  IF NOT FOUND OR v_fee_percent IS NULL OR v_fee_percent<0 OR v_fee_percent>100 THEN
    RETURN jsonb_build_object('success',false,'result_code','invalid_fee_setting');
  END IF;

  v_base_amount_yen := v_audience_count::bigint * v_event.spectator_fee_yen_per_person::bigint;
  v_fee_coins := CEIL(v_base_amount_yen * v_fee_percent / 100.0)::integer;
  v_fee_key := 'live_event_host_fee:' || v_event.id::text;

  IF v_fee_coins > 0 THEN
    SELECT * INTO v_charge FROM public.spend_coins(
      v_host_user_id, v_fee_coins, 'event_participation_fee',
      '主催ライブ観客料金の手数料（観客 ' || v_audience_count::text ||
      '人、1人 ' || v_event.spectator_fee_yen_per_person::text ||
      '円、料率 ' || v_fee_percent::text || '%）',
      v_fee_key, NULL, NULL, NULL
    );
    IF NOT COALESCE(v_charge.success,false) THEN
      RETURN jsonb_build_object('success',false,'result_code','insufficient_balance',
        'error_message',COALESCE(v_charge.error_message,'コイン残高が不足しています'));
    END IF;
    SELECT id INTO v_transaction_id FROM public.coin_transactions WHERE idempotency_key=v_fee_key;
    IF v_transaction_id IS NULL THEN
      RETURN jsonb_build_object('success',false,'result_code','transaction_not_found');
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
    'base_amount_yen',v_base_amount_yen,'fee_percent',v_fee_percent,'fee_amount_coins',v_fee_coins);
END;
$function$;
REVOKE ALL ON FUNCTION public.finalize_live_event(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_live_event(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.finalize_due_live_events(p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_event record;
  v_result jsonb;
  v_processed integer:=0;
  v_settled integer:=0;
  v_cancelled integer:=0;
  v_error integer:=0;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000,20261116);
  FOR v_event IN
    SELECT e.id FROM public.live_events e
    WHERE e.status IN ('open','closed')
      AND ((e.event_date+e.end_time) AT TIME ZONE 'Asia/Tokyo')<=now()
    ORDER BY e.event_date,e.end_time,e.id
    LIMIT GREATEST(1,LEAST(COALESCE(p_limit,100),500))
    FOR UPDATE SKIP LOCKED
  LOOP
    v_processed:=v_processed+1;
    v_result:=public.finalize_live_event(v_event.id);
    IF COALESCE((v_result->>'success')::boolean,false) THEN
      IF v_result->>'status'='completed' THEN v_settled:=v_settled+1;
      ELSIF v_result->>'status'='cancelled' THEN v_cancelled:=v_cancelled+1;
      END IF;
    ELSE
      v_error:=v_error+1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('processed_count',v_processed,'settled_count',v_settled,
    'cancelled_count',v_cancelled,'error_count',v_error);
END;
$function$;
REVOKE ALL ON FUNCTION public.finalize_due_live_events(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_due_live_events(integer) TO service_role;
COMMIT;
