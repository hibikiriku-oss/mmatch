CREATE OR REPLACE FUNCTION public.issue_same_day_qr_token(
  p_case_type text,
  p_case_id uuid,
  p_token_hash text,
  p_actor_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_token_id uuid;
  v_owner_user_id uuid;
  v_status text;
  v_request_type text;
  v_deleted_at timestamptz;
  v_performance_date date;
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
    FROM public.performance_requests pr
    JOIN public.facilities f ON f.id=pr.facility_id
    WHERE pr.id=p_case_id FOR UPDATE OF pr;

    IF NOT FOUND OR v_owner_user_id IS DISTINCT FROM p_actor_user_id
       OR v_deleted_at IS NOT NULL OR v_status NOT IN ('open','matched','closed')
       OR v_request_type NOT IN ('live','festival','session','rental')
       OR v_performance_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RAISE EXCEPTION 'この案件ではQRを発行できません';
    END IF;

  ELSIF p_case_type='live_event' THEN
    SELECT p.user_id,e.status,e.event_date
      INTO v_owner_user_id,v_status,v_performance_date
    FROM public.live_events e
    JOIN public.performers p ON p.id=e.host_performer_id
    WHERE e.id=p_case_id FOR UPDATE OF e;

    IF NOT FOUND OR v_owner_user_id IS DISTINCT FROM p_actor_user_id
       OR v_status NOT IN ('open','closed')
       OR v_performance_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
      RAISE EXCEPTION 'このライブではQRを発行できません';
    END IF;

  ELSE
    SELECT p.user_id,lo.status,lo.lesson_date
      INTO v_owner_user_id,v_status,v_performance_date
    FROM public.lesson_offers lo
    JOIN public.performers p ON p.id=lo.performer_id
    WHERE lo.id=p_case_id FOR UPDATE OF lo;

    IF NOT FOUND OR v_owner_user_id IS DISTINCT FROM p_actor_user_id
       OR v_status NOT IN ('open','closed')
       OR v_performance_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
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
$function$;

REVOKE ALL ON FUNCTION public.issue_same_day_qr_token(text,uuid,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_same_day_qr_token(text,uuid,text,uuid) TO service_role;
