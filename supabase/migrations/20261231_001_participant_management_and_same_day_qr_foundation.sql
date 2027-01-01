-- Shared participant management and same-day QR foundation.
BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

CREATE TABLE public.participant_management (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_type text NOT NULL CHECK (case_type IN ('performance_request','live_event','lesson_offer')),
  case_id uuid NOT NULL,
  case_category text NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('normal','same_day_qr')),
  source_record_id uuid NOT NULL,
  participation_type text NOT NULL CHECK (participation_type IN ('individual','band')),
  performer_id uuid REFERENCES public.performers(id) ON DELETE RESTRICT,
  band_id uuid REFERENCES public.bands(id) ON DELETE RESTRICT,
  participant_performer_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  participant_snapshot_available boolean NOT NULL DEFAULT false,
  band_name_snapshot text,
  band_leader_performer_id_snapshot uuid REFERENCES public.performers(id) ON DELETE SET NULL,
  attendance_checked boolean NOT NULL DEFAULT false,
  attendance_checked_at timestamptz,
  attendance_checked_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  payment_checked boolean NOT NULL DEFAULT false,
  payment_checked_at timestamptz,
  payment_checked_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  performance_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  cancellation_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT participant_management_source_uidx UNIQUE (case_type,source_record_id),
  CONSTRAINT participant_management_type_shape_check CHECK (
    (participation_type='individual' AND performer_id IS NOT NULL AND band_id IS NULL
      AND cardinality(participant_performer_ids)=1)
    OR
    (participation_type='band' AND performer_id IS NOT NULL AND band_id IS NOT NULL
      AND (cardinality(participant_performer_ids)>=1 OR participant_snapshot_available=false))
  ),
  CONSTRAINT participant_management_qr_category_check CHECK (
    case_type <> 'live_event' OR participation_type='individual'
  ),
  CONSTRAINT participant_management_performance_count_check CHECK (
    performance_count >= 0 AND (case_category='session' OR performance_count=0)
  )
);
CREATE INDEX participant_management_case_active_idx ON public.participant_management(case_type,case_id,status,created_at);
CREATE INDEX participant_management_performer_idx ON public.participant_management USING gin(participant_performer_ids);
ALTER TABLE public.participant_management ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.participant_management FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.participant_management TO service_role;

CREATE TABLE public.same_day_qr_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_type text NOT NULL CHECK (case_type IN ('performance_request','live_event','lesson_offer')),
  case_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired')),
  issued_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  issued_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX same_day_qr_tokens_one_active_per_case_uidx ON public.same_day_qr_tokens(case_type,case_id) WHERE status='active';
CREATE INDEX same_day_qr_tokens_case_idx ON public.same_day_qr_tokens(case_type,case_id,issued_at DESC);
ALTER TABLE public.same_day_qr_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.same_day_qr_tokens FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.same_day_qr_tokens TO service_role;

CREATE TABLE public.same_day_qr_identity_claims (
  case_type text NOT NULL CHECK (case_type IN ('performance_request','live_event','lesson_offer')),
  case_id uuid NOT NULL,
  performer_id uuid NOT NULL REFERENCES public.performers(id) ON DELETE RESTRICT,
  participant_management_id uuid NOT NULL REFERENCES public.participant_management(id) ON DELETE RESTRICT,
  source_record_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_type,case_id,performer_id)
);
ALTER TABLE public.same_day_qr_identity_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.same_day_qr_identity_claims FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.same_day_qr_identity_claims TO service_role;

CREATE OR REPLACE FUNCTION public.upsert_participant_management_source(
  p_case_type text,p_case_id uuid,p_case_category text,p_source_record_id uuid,
  p_participation_type text,p_performer_id uuid,p_band_id uuid,p_participant_performer_ids uuid[],
  p_snapshot_available boolean,p_band_name_snapshot text,p_band_leader_performer_id_snapshot uuid,
  p_status text,p_cancelled_at timestamptz DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE v_source_type text;
BEGIN
  v_source_type := CASE WHEN current_setting('app.participant_source',true)='same_day_qr'
    THEN 'same_day_qr' ELSE 'normal' END;
  INSERT INTO public.participant_management(
    case_type,case_id,case_category,source_type,source_record_id,participation_type,
    performer_id,band_id,participant_performer_ids,participant_snapshot_available,
    band_name_snapshot,band_leader_performer_id_snapshot,status,cancelled_at
  ) VALUES (
    p_case_type,p_case_id,p_case_category,v_source_type,p_source_record_id,p_participation_type,
    p_performer_id,p_band_id,COALESCE(p_participant_performer_ids,ARRAY[]::uuid[]),
    COALESCE(p_snapshot_available,false),p_band_name_snapshot,p_band_leader_performer_id_snapshot,
    p_status,p_cancelled_at
  )
  ON CONFLICT(case_type,source_record_id) DO UPDATE SET
    case_category=EXCLUDED.case_category,participation_type=EXCLUDED.participation_type,
    performer_id=EXCLUDED.performer_id,band_id=EXCLUDED.band_id,
    participant_performer_ids=EXCLUDED.participant_performer_ids,
    participant_snapshot_available=EXCLUDED.participant_snapshot_available,
    band_name_snapshot=EXCLUDED.band_name_snapshot,
    band_leader_performer_id_snapshot=EXCLUDED.band_leader_performer_id_snapshot,
    status=EXCLUDED.status,
    cancelled_at=CASE WHEN EXCLUDED.status='cancelled'
      THEN COALESCE(public.participant_management.cancelled_at,EXCLUDED.cancelled_at) ELSE NULL END,
    updated_at=now();
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_match_participant_management()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE v_request_type text; v_status text; v_ids uuid[]; v_snapshot boolean;
BEGIN
  SELECT request_type INTO v_request_type FROM public.performance_requests WHERE id=NEW.request_id;
  IF v_request_type IS NULL THEN RETURN NEW; END IF;
  v_status := CASE WHEN NEW.status='cancelled' OR NEW.performance_status='cancelled' THEN 'cancelled' ELSE 'active' END;
  IF NEW.band_id IS NULL THEN
    v_ids:=COALESCE(NEW.participant_performer_ids,ARRAY[NEW.performer_id]::uuid[]);
    v_snapshot:=COALESCE(NEW.participant_snapshot_available,false);
  ELSE
    v_ids:=COALESCE(NEW.participant_performer_ids,ARRAY[]::uuid[]);
    v_snapshot:=COALESCE(NEW.participant_snapshot_available,false) AND COALESCE(NEW.band_snapshot_available,false);
  END IF;
  IF v_status='cancelled' THEN
    UPDATE public.participant_management SET status='cancelled',cancelled_at=COALESCE(cancelled_at,now()),updated_at=now()
    WHERE case_type='performance_request' AND source_record_id=NEW.id;
  ELSE
    PERFORM public.upsert_participant_management_source(
      'performance_request',NEW.request_id,v_request_type,NEW.id,
      CASE WHEN NEW.band_id IS NULL THEN 'individual' ELSE 'band' END,
      NEW.performer_id,NEW.band_id,v_ids,v_snapshot,NEW.band_name_snapshot,
      NEW.band_leader_performer_id_snapshot,'active',NULL
    );
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_live_event_participant_management()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
BEGIN
  IF NEW.status='confirmed' THEN
    PERFORM public.upsert_participant_management_source(
      'live_event',NEW.live_event_id,'performer_live_event',NEW.id,'individual',
      NEW.performer_id,NULL,ARRAY[NEW.performer_id]::uuid[],true,NULL,NULL,'active',NULL
    );
  ELSIF NEW.status='cancelled' THEN
    UPDATE public.participant_management SET status='cancelled',
      cancelled_at=COALESCE(cancelled_at,NEW.cancelled_at,now()),updated_at=now()
    WHERE case_type='live_event' AND source_record_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_lesson_participant_management()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
BEGIN
  IF NEW.status='matched' THEN
    PERFORM public.upsert_participant_management_source(
      'lesson_offer',NEW.lesson_offer_id,'lesson',NEW.id,'individual',
      NEW.applicant_performer_id,NULL,ARRAY[NEW.applicant_performer_id]::uuid[],true,
      NULL,NULL,'active',NULL
    );
  ELSIF NEW.status='cancelled' THEN
    UPDATE public.participant_management SET status='cancelled',
      cancelled_at=COALESCE(cancelled_at,now()),updated_at=now()
    WHERE case_type='lesson_offer' AND source_record_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER trg_sync_match_participant_management
AFTER INSERT OR UPDATE OF status,performance_status ON public.matches
FOR EACH ROW EXECUTE FUNCTION public.sync_match_participant_management();
CREATE TRIGGER trg_sync_live_event_participant_management
AFTER INSERT OR UPDATE OF status ON public.live_event_participants
FOR EACH ROW EXECUTE FUNCTION public.sync_live_event_participant_management();
CREATE TRIGGER trg_sync_lesson_participant_management
AFTER INSERT OR UPDATE OF status ON public.lesson_applications
FOR EACH ROW EXECUTE FUNCTION public.sync_lesson_participant_management();

INSERT INTO public.participant_management(
  case_type,case_id,case_category,source_type,source_record_id,participation_type,
  performer_id,band_id,participant_performer_ids,participant_snapshot_available,
  band_name_snapshot,band_leader_performer_id_snapshot,status,created_at,updated_at
)
SELECT 'performance_request',m.request_id,pr.request_type,'normal',m.id,
  CASE WHEN m.band_id IS NULL THEN 'individual' ELSE 'band' END,
  m.performer_id,m.band_id,
  CASE WHEN m.band_id IS NULL THEN COALESCE(m.participant_performer_ids,ARRAY[m.performer_id]::uuid[])
    ELSE COALESCE(m.participant_performer_ids,ARRAY[]::uuid[]) END,
  CASE WHEN m.band_id IS NULL THEN COALESCE(m.participant_snapshot_available,false)
    ELSE COALESCE(m.participant_snapshot_available,false) AND COALESCE(m.band_snapshot_available,false) END,
  m.band_name_snapshot,m.band_leader_performer_id_snapshot,'active',m.matched_at,now()
FROM public.matches m JOIN public.performance_requests pr ON pr.id=m.request_id
WHERE m.status='active' AND m.performance_status IS DISTINCT FROM 'cancelled'
ON CONFLICT(case_type,source_record_id) DO NOTHING;

INSERT INTO public.participant_management(
  case_type,case_id,case_category,source_type,source_record_id,participation_type,
  performer_id,participant_performer_ids,participant_snapshot_available,status,created_at,updated_at
)
SELECT 'live_event',lep.live_event_id,'performer_live_event','normal',lep.id,'individual',
  lep.performer_id,ARRAY[lep.performer_id]::uuid[],true,'active',lep.joined_at,now()
FROM public.live_event_participants lep WHERE lep.status='confirmed'
ON CONFLICT(case_type,source_record_id) DO NOTHING;

INSERT INTO public.participant_management(
  case_type,case_id,case_category,source_type,source_record_id,participation_type,
  performer_id,participant_performer_ids,participant_snapshot_available,status,created_at,updated_at
)
SELECT 'lesson_offer',la.lesson_offer_id,'lesson','normal',la.id,'individual',
  la.applicant_performer_id,ARRAY[la.applicant_performer_id]::uuid[],true,'active',
  COALESCE(la.matched_at,la.created_at),now()
FROM public.lesson_applications la WHERE la.status='matched'
ON CONFLICT(case_type,source_record_id) DO NOTHING;

REVOKE ALL ON FUNCTION public.upsert_participant_management_source(text,uuid,text,uuid,text,uuid,uuid,uuid[],boolean,text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.sync_match_participant_management() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.sync_live_event_participant_management() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.sync_lesson_participant_management() FROM PUBLIC,anon,authenticated;
COMMIT;
