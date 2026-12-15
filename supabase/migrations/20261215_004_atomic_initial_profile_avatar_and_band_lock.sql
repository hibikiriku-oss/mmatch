-- Make initial profile + avatar writes atomic and align band-profile lock order.
BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);

DO $preflight$
BEGIN
  IF to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL
     OR to_regclass('public.users') IS NULL
     OR to_regclass('public.performers') IS NULL
     OR to_regclass('public.facilities') IS NULL
     OR to_regclass('public.bands') IS NULL THEN
    RAISE EXCEPTION 'Required global gate or profile tables are missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.users'::regclass
      AND tgname='trg_global_mutation_gate' AND NOT tgisinternal
      AND tgenabled IN ('O','A')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.performers'::regclass
      AND tgname='trg_global_mutation_gate' AND NOT tgisinternal
      AND tgenabled IN ('O','A')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.facilities'::regclass
      AND tgname='trg_global_mutation_gate' AND NOT tgisinternal
      AND tgenabled IN ('O','A')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid='public.bands'::regclass
      AND tgname='trg_global_mutation_gate' AND NOT tgisinternal
      AND tgenabled IN ('O','A')
  ) THEN
    RAISE EXCEPTION 'A required global mutation gate trigger is missing or disabled';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.create_performer_profile_with_avatar(
  p_user_id uuid,p_name text,p_area text,p_areas text[],p_instruments text[],
  p_genres text[],p_bio text,p_status_level text,p_avatar_type text,p_avatar_emoji text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_performer public.performers%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id=p_user_id AND u.account_status='active'
  ) THEN
    RETURN jsonb_build_object('success',false,'error','有効なアカウントが必要です');
  END IF;

  IF NULLIF(btrim(COALESCE(p_name,'')),'') IS NULL
     OR NULLIF(btrim(COALESCE(p_area,'')),'') IS NULL
     OR COALESCE(cardinality(p_areas),0)=0
     OR COALESCE(cardinality(p_instruments),0)=0
     OR COALESCE(cardinality(p_genres),0)=0
     OR p_status_level IS NULL
     OR p_status_level NOT IN ('beginner','amateur','pro') THEN
    RETURN jsonb_build_object('success',false,'error','プロフィールの入力内容が正しくありません');
  END IF;

  IF p_avatar_type IS NULL OR p_avatar_type NOT IN ('line','emoji')
     OR (p_avatar_type='emoji' AND NULLIF(btrim(COALESCE(p_avatar_emoji,'')),'') IS NULL) THEN
    RETURN jsonb_build_object('success',false,'error','プロフィールアイコンの設定が正しくありません');
  END IF;

  UPDATE public.users
  SET avatar_type=p_avatar_type,
      avatar_emoji=CASE WHEN p_avatar_type='emoji' THEN btrim(p_avatar_emoji) ELSE NULL END
  WHERE id=p_user_id AND account_status='active';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success',false,'error','有効なアカウントが必要です');
  END IF;

  INSERT INTO public.performers (
    user_id,name,area,areas,instruments,genres,bio,status_level
  ) VALUES (
    p_user_id,btrim(p_name),btrim(p_area),p_areas,p_instruments,p_genres,
    COALESCE(p_bio,''),p_status_level
  )
  ON CONFLICT (user_id) DO UPDATE SET
    name=EXCLUDED.name,area=EXCLUDED.area,areas=EXCLUDED.areas,
    instruments=EXCLUDED.instruments,genres=EXCLUDED.genres,
    bio=EXCLUDED.bio,status_level=EXCLUDED.status_level
  RETURNING * INTO v_performer;

  RETURN jsonb_build_object('success',true,'performer',to_jsonb(v_performer));
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_facility_profile_with_avatar(
  p_user_id uuid,p_name text,p_facility_type text,p_address text,
  p_description text,p_avatar_type text,p_avatar_emoji text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_facility public.facilities%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id=p_user_id AND u.account_status='active'
  ) THEN
    RETURN jsonb_build_object('success',false,'error','有効な施設アカウントが必要です');
  END IF;

  IF NULLIF(btrim(COALESCE(p_name,'')),'') IS NULL
     OR NULLIF(btrim(COALESCE(p_facility_type,'')),'') IS NULL
     OR NULLIF(btrim(COALESCE(p_address,'')),'') IS NULL THEN
    RETURN jsonb_build_object('success',false,'error','必須項目が入力されていません');
  END IF;

  IF p_avatar_type IS NULL OR p_avatar_type NOT IN ('line','emoji')
     OR (p_avatar_type='emoji' AND NULLIF(btrim(COALESCE(p_avatar_emoji,'')),'') IS NULL) THEN
    RETURN jsonb_build_object('success',false,'error','プロフィールアイコンの設定が正しくありません');
  END IF;

  UPDATE public.users
  SET avatar_type=p_avatar_type,
      avatar_emoji=CASE WHEN p_avatar_type='emoji' THEN btrim(p_avatar_emoji) ELSE NULL END
  WHERE id=p_user_id AND account_status='active';

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success',false,'error','有効な施設アカウントが必要です');
  END IF;

  INSERT INTO public.facilities (
    user_id,name,facility_type,address,description
  ) VALUES (
    p_user_id,btrim(p_name),btrim(p_facility_type),btrim(p_address),COALESCE(p_description,'')
  )
  ON CONFLICT (user_id) DO UPDATE SET
    name=EXCLUDED.name,facility_type=EXCLUDED.facility_type,
    address=EXCLUDED.address,description=EXCLUDED.description
  RETURNING * INTO v_facility;

  RETURN jsonb_build_object('success',true,'facility',to_jsonb(v_facility));
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_band_profile(p_band_id uuid, p_performer_id uuid, p_name text, p_description text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid;
  v_band public.bands%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  IF p_band_id IS NULL OR p_performer_id IS NULL
     OR p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 100
     OR (p_description IS NOT NULL AND char_length(p_description) > 1000) THEN
    RETURN jsonb_build_object('success', false, 'error', 'バンド名または紹介文の入力内容が正しくありません');
  END IF;

  SELECT p.user_id INTO v_user_id
  FROM public.performers p
  WHERE p.id = p_performer_id;
  IF NOT FOUND OR v_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u WHERE u.id=v_user_id AND u.account_status='active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', '有効な演奏者アカウントが必要です');
  END IF;

  SELECT * INTO v_band
  FROM public.bands b
  WHERE b.id=p_band_id AND b.status='active'
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', '活動中のバンドが見つかりません');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.band_members bm
    WHERE bm.band_id=p_band_id AND bm.performer_id=p_performer_id
      AND bm.role='leader' AND bm.status='active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'バンド情報を編集できるのはリーダーだけです');
  END IF;

  UPDATE public.bands
  SET name=btrim(p_name),
      description=NULLIF(btrim(COALESCE(p_description,'')),''),
      updated_at=now()
  WHERE id=p_band_id;

  SELECT * INTO v_band FROM public.bands WHERE id=p_band_id;
  RETURN jsonb_build_object(
    'success', true,
    'band', jsonb_build_object('id',v_band.id,'name',v_band.name,'description',v_band.description)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_performer_profile_with_avatar(uuid,text,text,text[],text[],text[],text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_facility_profile_with_avatar(uuid,text,text,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_performer_profile_with_avatar(uuid,text,text,text[],text[],text[],text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_facility_profile_with_avatar(uuid,text,text,text,text,text,text) TO service_role;

DO $postflight$
BEGIN
  IF NOT has_function_privilege('service_role',to_regprocedure('public.create_performer_profile_with_avatar(uuid,text,text,text[],text[],text[],text,text,text,text)'),'EXECUTE')
     OR has_function_privilege('authenticated',to_regprocedure('public.create_performer_profile_with_avatar(uuid,text,text,text[],text[],text[],text,text,text,text)'),'EXECUTE')
     OR has_function_privilege('anon',to_regprocedure('public.create_performer_profile_with_avatar(uuid,text,text,text[],text[],text[],text,text,text,text)'),'EXECUTE')
     OR NOT has_function_privilege('service_role',to_regprocedure('public.create_facility_profile_with_avatar(uuid,text,text,text,text,text,text)'),'EXECUTE')
     OR has_function_privilege('authenticated',to_regprocedure('public.create_facility_profile_with_avatar(uuid,text,text,text,text,text,text)'),'EXECUTE')
     OR has_function_privilege('anon',to_regprocedure('public.create_facility_profile_with_avatar(uuid,text,text,text,text,text,text)'),'EXECUTE')
     OR position('pg_advisory_xact_lock(2147483000, 20261116)' IN pg_get_functiondef(to_regprocedure('public.update_band_profile(uuid,uuid,text,text)'))) = 0
     OR position('pg_advisory_xact_lock(2147483000, 20261116)' IN pg_get_functiondef(to_regprocedure('public.update_band_profile(uuid,uuid,text,text)'))) >
        position('FOR UPDATE' IN upper(pg_get_functiondef(to_regprocedure('public.update_band_profile(uuid,uuid,text,text)')))) THEN
    RAISE EXCEPTION 'Atomic profile RPC or band lock-order postflight failed';
  END IF;
END;
$postflight$;

NOTIFY pgrst, 'reload schema';
COMMIT;
