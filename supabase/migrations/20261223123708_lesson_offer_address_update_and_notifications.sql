BEGIN;

CREATE OR REPLACE FUNCTION public.update_lesson_offer_with_address(
  p_offer_id uuid, p_performer_id uuid, p_title text, p_description text,
  p_instruments text[], p_genres text[], p_area text, p_lesson_date date,
  p_start_time time without time zone, p_end_time time without time zone,
  p_lesson_fee integer, p_capacity integer, p_target_levels text[], p_address text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE v_user_id uuid; v_status text; v_matched_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  IF p_offer_id IS NULL OR p_performer_id IS NULL OR p_title IS NULL OR btrim(p_title) = ''
     OR length(p_title) > 120 OR p_lesson_fee IS NULL OR p_lesson_fee < 0
     OR p_capacity IS NULL OR p_capacity < 1 OR p_capacity > 100
     OR p_target_levels IS NULL OR cardinality(p_target_levels) = 0
     OR (p_address IS NOT NULL AND length(p_address) > 500)
     OR EXISTS (SELECT 1 FROM unnest(p_target_levels) lv(level) WHERE lv.level NOT IN ('初心者','アマ','プロ')) THEN
    RETURN jsonb_build_object('success', false, 'error', '募集内容、料金、定員、住所、対象ランクの指定が正しくありません');
  END IF;
  IF NOT (p_lesson_date IS NULL AND p_start_time IS NULL AND p_end_time IS NULL)
     AND (p_lesson_date IS NULL OR p_start_time IS NULL OR p_end_time IS NULL OR p_end_time <= p_start_time) THEN
    RETURN jsonb_build_object('success', false, 'error', '日時を設定する場合は日付・開始時間・終了時間が必要です');
  END IF;
  IF p_lesson_date IS NOT NULL AND p_lesson_date < (now() AT TIME ZONE 'Asia/Tokyo')::date THEN
    RETURN jsonb_build_object('success', false, 'error', '過去の日付ではレッスン募集を設定できません');
  END IF;
  SELECT p.user_id, lo.status INTO v_user_id, v_status
  FROM public.lesson_offers lo JOIN public.performers p ON p.id = lo.performer_id
  WHERE lo.id = p_offer_id AND lo.performer_id = p_performer_id
  FOR UPDATE OF lo;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', '募集が見つからないか、編集する権限がありません'); END IF;
  IF v_status <> 'open' THEN RETURN jsonb_build_object('success', false, 'error', '募集中のレッスンのみ編集できます'); END IF;
  SELECT COUNT(*)::integer INTO v_matched_count FROM public.lesson_applications WHERE lesson_offer_id = p_offer_id AND status = 'matched';
  IF v_matched_count > 0 THEN RETURN jsonb_build_object('success', false, 'error', 'マッチング成立後は募集条件を編集できません'); END IF;
  IF p_capacity < v_matched_count THEN
    RETURN jsonb_build_object('success', false, 'error', format('定員は成立済み人数（%s人）以上にしてください', v_matched_count));
  END IF;
  UPDATE public.lesson_offers SET
    title = btrim(p_title),
    description = NULLIF(btrim(COALESCE(p_description, '')), ''),
    instruments = COALESCE(p_instruments, '{}'),
    genres = COALESCE(p_genres, '{}'),
    area = NULLIF(btrim(COALESCE(p_area, '')), ''),
    address = NULLIF(btrim(COALESCE(p_address, '')), ''),
    lesson_date = p_lesson_date,
    start_time = p_start_time,
    end_time = p_end_time,
    lesson_fee = p_lesson_fee,
    capacity = p_capacity,
    target_levels = ARRAY(SELECT DISTINCT lv.level FROM unnest(p_target_levels) lv(level) ORDER BY lv.level)
  WHERE id = p_offer_id;
  RETURN jsonb_build_object('success', true, 'message', '募集内容を更新しました');
END;
$function$;
REVOKE ALL ON FUNCTION public.update_lesson_offer_with_address(uuid,uuid,text,text,text[],text[],text,date,time without time zone,time without time zone,integer,integer,text[],text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_lesson_offer_with_address(uuid,uuid,text,text,text[],text[],text,date,time without time zone,time without time zone,integer,integer,text[],text) TO service_role;

DO $notification$
DECLARE v_def text; v_old text; v_new text;
BEGIN
  SELECT pg_get_functiondef('public.enqueue_lesson_offer_update_line_notifications()'::regprocedure) INTO v_def;
  v_def := replace(v_def, E'\\r\\n', E'\\n');
  v_old := '     AND NEW.area IS NOT DISTINCT FROM OLD.area' || E'\n';
  v_new := v_old || '     AND NEW.address IS NOT DISTINCT FROM OLD.address' || E'\n';
  IF position(v_old in v_def) = 0 THEN RAISE EXCEPTION 'lesson update notification comparison anchor changed'; END IF;
  v_def := replace(v_def, v_old, v_new);
  v_old := '    || COALESCE(NEW.title, ''未設定'')';
  v_new := v_old || E'\n' || '    || chr(10) || ''住所：'' || COALESCE(NEW.address, ''未設定'')';
  IF position(v_old in v_def) = 0 THEN RAISE EXCEPTION 'lesson update notification text anchor changed'; END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
END
$notification$;

COMMIT;
