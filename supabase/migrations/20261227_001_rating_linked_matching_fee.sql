ALTER TABLE public.coin_rate_settings
  ADD COLUMN IF NOT EXISTS rating_match_fee_multiplier numeric(5,2) NOT NULL DEFAULT 1.00;

ALTER TABLE public.coin_rate_settings
  DROP CONSTRAINT IF EXISTS coin_rate_settings_rating_match_fee_multiplier_check;
ALTER TABLE public.coin_rate_settings
  ADD CONSTRAINT coin_rate_settings_rating_match_fee_multiplier_check
  CHECK (rating_match_fee_multiplier >= 0 AND rating_match_fee_multiplier <= 100);

-- Preview environments may have schema without the singleton settings row.
INSERT INTO public.coin_rate_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.reviews
  ADD COLUMN IF NOT EXISTS rating_target_band_id uuid
  REFERENCES public.bands(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS reviews_rating_target_band_id_idx
  ON public.reviews (rating_target_band_id)
  WHERE rating_target_band_id IS NOT NULL;

-- Keep the existing RPC contract while recording a facility's rating against
-- the band when the completed match was made with a band application.
DO $migration$
DECLARE
  v_definition text;
BEGIN
  SELECT pg_get_functiondef(
    'public.create_review_with_reward(uuid,uuid,uuid,integer,text)'::regprocedure
  ) INTO v_definition;
  v_definition := replace(v_definition, chr(13), '');

  IF position('m.performer_id,' || chr(10) || '    m.status' IN v_definition) = 0
     OR position('reviewee_id,' || chr(10) || '    rating,' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'create_review_with_reward has an unexpected definition; refusing unsafe migration';
  END IF;

  v_definition := replace(
    v_definition,
    'm.performer_id,' || chr(10) || '    m.status',
    'm.performer_id,' || chr(10) || '    m.band_id,' || chr(10) || '    m.status'
  );
  v_definition := replace(
    v_definition,
    '    reviewee_id,' || chr(10) || '    rating,',
    '    reviewee_id,' || chr(10) || '    rating_target_band_id,' || chr(10) || '    rating,'
  );
  v_definition := replace(
    v_definition,
    '    p_reviewee_id,' || chr(10) || '    p_rating,',
    '    p_reviewee_id,' || chr(10) || '    CASE WHEN p_reviewer_id = v_match.facility_user_id THEN v_match.band_id ELSE NULL END,' || chr(10) || '    p_rating,'
  );

  IF position('rating_target_band_id' IN v_definition) = 0
     OR position('m.band_id' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'Unable to add band-specific review target; refusing unsafe migration';
  END IF;

  EXECUTE v_definition;
END
$migration$;

-- Apply the rating multiplier to the facility's matching fee inside the
-- existing atomic match-creation transaction. A band's own ratings are used
-- for band applications; individual performer ratings are used otherwise.
DO $migration$
DECLARE
  v_definition text;
  v_marker text;
  v_replacement text;
  v_marker_position integer;
BEGIN
  SELECT pg_get_functiondef(
    'public.accept_application_with_coins_pre_reward_fee_v48(uuid,uuid,uuid)'::regprocedure
  ) INTO v_definition;
  v_definition := replace(v_definition, chr(13), '');

  IF position('v_required_match_fee integer := 100;' IN v_definition) = 0
     OR position('IF v_event THEN' IN v_definition) = 0
     OR position('SELECT COALESCE(s.application_fee_coins, 10), COALESCE(s.match_fee_coins, 100)' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'accept_application_with_coins_pre_reward_fee_v48 has an unexpected definition; refusing unsafe migration';
  END IF;

  v_definition := replace(
    v_definition,
    '  v_required_match_fee integer := 100;',
    '  v_required_match_fee integer := 100;' || chr(10) ||
    '  v_rating_multiplier numeric := 1.00;' || chr(10) ||
    '  v_rating_total bigint := 0;' || chr(10) ||
    '  v_rating_fee bigint := 0;'
  );

  v_definition := replace(
    v_definition,
    'SELECT COALESCE(s.application_fee_coins, 10), COALESCE(s.match_fee_coins, 100)' || chr(10) ||
    '  INTO v_required_application_fee, v_required_match_fee',
    'SELECT COALESCE(s.application_fee_coins, 10), COALESCE(s.match_fee_coins, 100), COALESCE(s.rating_match_fee_multiplier, 1.00)' || chr(10) ||
    '  INTO v_required_application_fee, v_required_match_fee, v_rating_multiplier'
  );

  v_definition := replace(
    v_definition,
    '  IF v_required_application_fee < 1 OR v_required_application_fee > 1000000' || chr(10) ||
    '     OR v_required_match_fee < 1 OR v_required_match_fee > 1000000',
    '  IF v_required_application_fee < 1 OR v_required_application_fee > 1000000' || chr(10) ||
    '     OR v_required_match_fee < 1 OR v_required_match_fee > 1000000' || chr(10) ||
    '     OR v_rating_multiplier < 0 OR v_rating_multiplier > 100'
  );

  v_marker := '  IF v_event THEN' || chr(10) ||
    '    SELECT CASE WHEN v_request_type = ''rental''';
  v_replacement :=
    '  IF v_application_band_id IS NOT NULL THEN' || chr(10) ||
    '    SELECT COALESCE(SUM(r.rating), 0)::bigint INTO v_rating_total' || chr(10) ||
    '    FROM public.reviews r WHERE r.rating_target_band_id = v_application_band_id;' || chr(10) ||
    '  ELSE' || chr(10) ||
    '    SELECT COALESCE(SUM(r.rating), 0)::bigint INTO v_rating_total' || chr(10) ||
    '    FROM public.reviews r WHERE r.reviewee_id = v_performer_user_id AND r.rating_target_band_id IS NULL;' || chr(10) ||
    '  END IF;' || chr(10) ||
    '  v_rating_fee := CEIL(v_rating_total * v_rating_multiplier);' || chr(10) ||
    '  IF v_rating_fee > 2147483647 - v_required_match_fee THEN' || chr(10) ||
    '    RAISE EXCEPTION ''評価連動手数料が上限を超えています。管理者にお問い合わせください'';' || chr(10) ||
    '  END IF;' || chr(10) ||
    '  v_required_match_fee := v_required_match_fee + v_rating_fee::integer;' || chr(10) ||
    v_marker;
  v_marker_position := strpos(v_definition, v_marker);
  IF v_marker_position = 0 THEN
    RAISE EXCEPTION 'Unable to find facility match fee block; refusing unsafe migration';
  END IF;
  v_definition := overlay(
    v_definition placing v_replacement
    from v_marker_position for char_length(v_marker)
  );

  IF position('v_rating_multiplier' IN v_definition) = 0
     OR position('rating_target_band_id' IN v_definition) = 0
     OR position('v_rating_fee' IN v_definition) = 0 THEN
    RAISE EXCEPTION 'Unable to add rating-linked matching fee logic; refusing unsafe migration';
  END IF;

  EXECUTE v_definition;
END
$migration$;
