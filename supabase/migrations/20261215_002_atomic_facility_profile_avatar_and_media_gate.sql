-- Keep the global mutation gate compatible with its statement-level
-- trigger function on databases where the original media migrations were applied.
BEGIN;

DROP TRIGGER IF EXISTS trg_global_mutation_gate ON public.media_option_subscriptions;
CREATE TRIGGER trg_global_mutation_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.media_option_subscriptions
  FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

DROP TRIGGER IF EXISTS trg_global_mutation_gate ON public.media_assets;
CREATE TRIGGER trg_global_mutation_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.media_assets
  FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

DROP TRIGGER IF EXISTS trg_global_mutation_gate ON public.profile_video_links;
CREATE TRIGGER trg_global_mutation_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.profile_video_links
  FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

CREATE OR REPLACE FUNCTION public.update_facility_profile_with_avatar(
  p_user_id uuid,
  p_name text,
  p_facility_type text,
  p_address text,
  p_description text,
  p_avatar_type text,
  p_avatar_emoji text,
  p_picture_url text,
  p_media_asset_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog','public','pg_temp'
AS $function$
DECLARE
  v_facility public.facilities%ROWTYPE;
  v_picture_url text;
BEGIN
  IF p_user_id IS NULL
     OR NULLIF(btrim(p_name), '') IS NULL
     OR NULLIF(btrim(p_facility_type), '') IS NULL
     OR NULLIF(btrim(p_address), '') IS NULL
     OR p_avatar_type IS NULL
     OR p_avatar_type NOT IN ('line', 'emoji', 'media') THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_input');
  END IF;

  IF p_avatar_type = 'emoji' AND NULLIF(btrim(p_avatar_emoji), '') IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_avatar');
  END IF;

  -- Acquire the application's global writer lock before any row locks.
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);

  -- Lock the account before its facility row; both writes remain atomic.
  PERFORM 1 FROM public.users
    WHERE id = p_user_id AND account_status = 'active'
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'active_user_not_found');
  END IF;

  SELECT * INTO v_facility
    FROM public.facilities
    WHERE user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'facility_not_found');
  END IF;

  IF p_avatar_type = 'media' THEN
    IF p_media_asset_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.media_assets
      WHERE id = p_media_asset_id
        AND owner_user_id = p_user_id
        AND scope_type = 'facility_profile'
        AND scope_id = v_facility.id
        AND slot_index = 0
        AND is_deleted = false
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'media_asset_not_found');
    END IF;
    v_picture_url := '/api/profile-avatar/' || p_media_asset_id::text;
  ELSE
    v_picture_url := p_picture_url;
  END IF;

  UPDATE public.facilities
    SET name = btrim(p_name),
        facility_type = btrim(p_facility_type),
        address = btrim(p_address),
        description = COALESCE(p_description, '')
    WHERE id = v_facility.id
    RETURNING * INTO v_facility;

  UPDATE public.users
    SET avatar_type = p_avatar_type,
        avatar_emoji = CASE WHEN p_avatar_type = 'emoji' THEN btrim(p_avatar_emoji) ELSE NULL END,
        picture_url = v_picture_url
    WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'success', true,
    'facility', jsonb_build_object(
      'id', v_facility.id,
      'user_id', v_facility.user_id,
      'name', v_facility.name,
      'facility_type', v_facility.facility_type,
      'address', v_facility.address,
      'description', v_facility.description
    )
  );
END;
$function$;

ALTER FUNCTION public.update_facility_profile_with_avatar(uuid,text,text,text,text,text,text,text,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.update_facility_profile_with_avatar(uuid,text,text,text,text,text,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_facility_profile_with_avatar(uuid,text,text,text,text,text,text,text,uuid) TO service_role;

COMMIT;
