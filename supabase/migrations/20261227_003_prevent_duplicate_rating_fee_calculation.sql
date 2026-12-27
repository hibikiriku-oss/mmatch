DO $migration$
DECLARE
  v_definition text;
  v_rating_block text;
  v_first_position integer;
  v_second_relative_position integer;
  v_second_position integer;
BEGIN
  SELECT pg_get_functiondef(
    'public.accept_application_with_coins_pre_reward_fee_v48(uuid,uuid,uuid)'::regprocedure
  ) INTO v_definition;
  v_definition := replace(v_definition, chr(13), '');

  v_rating_block :=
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
    '  v_required_match_fee := v_required_match_fee + v_rating_fee::integer;';

  v_first_position := strpos(v_definition, v_rating_block);
  IF v_first_position = 0 THEN
    RAISE EXCEPTION 'Rating fee block was not found; refusing correction';
  END IF;

  v_second_relative_position := strpos(
    substring(v_definition from v_first_position + char_length(v_rating_block)),
    v_rating_block
  );

  IF v_second_relative_position > 0 THEN
    v_second_position := v_first_position + char_length(v_rating_block) + v_second_relative_position - 1;
    v_definition := overlay(
      v_definition placing ''
      from v_second_position for char_length(v_rating_block)
    );
  END IF;

  EXECUTE v_definition;
END
$migration$;
