BEGIN;

CREATE TABLE IF NOT EXISTS public.lesson_completion_dispute_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_application_id uuid NOT NULL REFERENCES public.lesson_applications(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'resolved')),
  dispute_reason text NOT NULL,
  disputed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  disputed_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by_line_user_id text,
  resolution_note text,
  resolution_source text CHECK (resolution_source IS NULL OR resolution_source IN ('admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS lesson_completion_dispute_one_open_idx
  ON public.lesson_completion_dispute_cases (lesson_application_id)
  WHERE status = 'in_progress';
CREATE INDEX IF NOT EXISTS lesson_completion_dispute_status_created_idx
  ON public.lesson_completion_dispute_cases (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.lesson_completion_dispute_admin_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES public.lesson_completion_dispute_cases(id) ON DELETE RESTRICT,
  admin_line_user_id text NOT NULL,
  action_type text NOT NULL CHECK (action_type IN ('started', 'note', 'hold', 'incomplete', 'completed')),
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lesson_completion_dispute_actions_case_created_idx
  ON public.lesson_completion_dispute_admin_actions (case_id, created_at);

ALTER TABLE public.lesson_completion_dispute_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lesson_completion_dispute_admin_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.lesson_completion_dispute_cases FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON public.lesson_completion_dispute_admin_actions FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.enqueue_lesson_completion_notifications(p_lesson_application_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_title text;
  v_teacher_line text;
  v_student_line text;
  v_text text;
BEGIN
  SELECT lo.title, teacher_user.line_user_id, student_user.line_user_id
    INTO v_title, v_teacher_line, v_student_line
  FROM public.lesson_applications la
  JOIN public.lesson_offers lo ON lo.id = la.lesson_offer_id
  JOIN public.performers teacher ON teacher.id = lo.performer_id
  JOIN public.users teacher_user ON teacher_user.id = teacher.user_id
  JOIN public.performers student ON student.id = la.applicant_performer_id
  JOIN public.users student_user ON student_user.id = student.user_id
  WHERE la.id = p_lesson_application_id
    AND la.status = 'matched'
    AND la.completed_at IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;

  v_text := 'レッスンの完了が確定しました。募集：' || COALESCE(v_title, 'レッスン') ||
    chr(10) || '詳細はLINEミニアプリでご確認ください。';

  IF NULLIF(v_teacher_line, '') IS NOT NULL AND v_teacher_line NOT LIKE 'withdrawn:%' THEN
    INSERT INTO public.line_notification_outbox (event_key, recipient_line_user_id, messages)
    VALUES ('lesson_completed:' || p_lesson_application_id::text || ':teacher',
      v_teacher_line, jsonb_build_array(jsonb_build_object('type','text','text',v_text)))
    ON CONFLICT (event_key) DO NOTHING;
  END IF;
  IF NULLIF(v_student_line, '') IS NOT NULL AND v_student_line NOT LIKE 'withdrawn:%' THEN
    INSERT INTO public.line_notification_outbox (event_key, recipient_line_user_id, messages)
    VALUES ('lesson_completed:' || p_lesson_application_id::text || ':student',
      v_student_line, jsonb_build_array(jsonb_build_object('type','text','text',v_text)))
    ON CONFLICT (event_key) DO NOTHING;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_lesson_completion(
  p_lesson_application_id uuid, p_actor_performer_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_app public.lesson_applications%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_completed_now boolean := false;
  v_reported_at timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  SELECT * INTO v_app FROM public.lesson_applications
  WHERE id = p_lesson_application_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン応募が見つかりません'); END IF;
  IF v_app.status IS DISTINCT FROM 'matched' THEN
    RETURN jsonb_build_object('success',false,'errorMessage','成立済みレッスンのみ完了報告できます');
  END IF;
  IF v_app.completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success',true,'alreadyCompleted',true,'completedAt',v_app.completed_at);
  END IF;
  IF v_app.completion_disputed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'errorMessage','異議申し立て中のため完了報告を確定できません');
  END IF;

  SELECT * INTO v_offer FROM public.lesson_offers WHERE id = v_app.lesson_offer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン募集が見つかりません'); END IF;

  IF p_actor_performer_id = v_offer.performer_id THEN
    UPDATE public.lesson_applications
    SET teacher_completion_reported_at = COALESCE(teacher_completion_reported_at, now())
    WHERE id = v_app.id
    RETURNING teacher_completion_reported_at INTO v_reported_at;
  ELSIF p_actor_performer_id = v_app.applicant_performer_id THEN
    UPDATE public.lesson_applications
    SET student_completion_reported_at = COALESCE(student_completion_reported_at, now())
    WHERE id = v_app.id
    RETURNING student_completion_reported_at INTO v_reported_at;
  ELSE
    RETURN jsonb_build_object('success',false,'errorMessage','このレッスンを完了報告する権限がありません');
  END IF;

  SELECT * INTO v_app FROM public.lesson_applications WHERE id = v_app.id;
  IF v_app.teacher_completion_reported_at IS NOT NULL
     AND v_app.student_completion_reported_at IS NOT NULL
     AND v_app.completion_disputed_at IS NULL
     AND v_app.completed_at IS NULL THEN
    UPDATE public.lesson_applications SET completed_at = now()
    WHERE id = v_app.id AND completed_at IS NULL AND completion_disputed_at IS NULL
    RETURNING true INTO v_completed_now;
    IF COALESCE(v_completed_now, false) THEN
      PERFORM public.enqueue_lesson_completion_notifications(v_app.id);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success',true, 'reportedAt',v_reported_at,
    'completed',COALESCE(v_completed_now,false),
    'completedAt',(SELECT completed_at FROM public.lesson_applications WHERE id=v_app.id)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.auto_complete_lessons()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_app_id uuid;
  v_count integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  FOR v_app_id IN
    SELECT la.id
    FROM public.lesson_applications la
    WHERE la.status = 'matched'
      AND la.completed_at IS NULL
      AND la.completion_disputed_at IS NULL
      AND (la.teacher_completion_reported_at IS NOT NULL OR la.student_completion_reported_at IS NOT NULL)
      AND LEAST(la.teacher_completion_reported_at, la.student_completion_reported_at) <= now() - interval '7 days'
    ORDER BY la.id
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.lesson_applications
    SET completed_at = now()
    WHERE id = v_app_id AND completed_at IS NULL AND completion_disputed_at IS NULL;
    IF FOUND THEN
      PERFORM public.enqueue_lesson_completion_notifications(v_app_id);
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.report_lesson_completion_dispute(
  p_lesson_application_id uuid, p_actor_performer_id uuid, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_app public.lesson_applications%ROWTYPE;
  v_offer public.lesson_offers%ROWTYPE;
  v_case_id uuid;
  v_user_id uuid;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) < 1 OR length(btrim(p_reason)) > 2000 THEN
    RETURN jsonb_build_object('success',false,'errorMessage','異議申し立て理由は1〜2000文字で入力してください');
  END IF;
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  SELECT * INTO v_app FROM public.lesson_applications
  WHERE id = p_lesson_application_id FOR UPDATE;
  IF NOT FOUND OR v_app.status IS DISTINCT FROM 'matched' THEN
    RETURN jsonb_build_object('success',false,'errorMessage','対象の成立済みレッスンが見つかりません');
  END IF;
  SELECT * INTO v_offer FROM public.lesson_offers WHERE id = v_app.lesson_offer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','レッスン募集が見つかりません'); END IF;
  IF p_actor_performer_id <> v_offer.performer_id AND p_actor_performer_id <> v_app.applicant_performer_id THEN
    RETURN jsonb_build_object('success',false,'errorMessage','このレッスンに異議申し立てする権限がありません');
  END IF;
  IF v_app.completion_disputed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'errorMessage','このレッスンは既に異議申し立て中です');
  END IF;
  SELECT u.id INTO v_user_id FROM public.performers p JOIN public.users u ON u.id=p.user_id
  WHERE p.id=p_actor_performer_id;
  UPDATE public.lesson_applications
  SET completion_disputed_at=now(), completion_disputed_by=v_user_id,
      completion_dispute_reason=btrim(p_reason)
  WHERE id=v_app.id;
  INSERT INTO public.lesson_completion_dispute_cases
    (lesson_application_id, dispute_reason, disputed_by)
  VALUES (v_app.id, btrim(p_reason), v_user_id)
  RETURNING id INTO v_case_id;
  RETURN jsonb_build_object('success',true,'caseId',v_case_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.manage_lesson_completion_dispute_case(
  p_case_id uuid, p_admin_line_user_id text, p_action_type text, p_note text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_case public.lesson_completion_dispute_cases%ROWTYPE;
  v_app public.lesson_applications%ROWTYPE;
  v_action_id uuid;
BEGIN
  IF p_action_type NOT IN ('started','note','hold','incomplete','completed')
     OR p_note IS NULL OR length(btrim(p_note)) < 1 OR length(btrim(p_note)) > 2000 THEN
    RAISE EXCEPTION '入力内容が不正です';
  END IF;
  PERFORM pg_advisory_xact_lock(2147483000, 20261116);
  SELECT lesson_application_id INTO v_app.id
  FROM public.lesson_completion_dispute_cases WHERE id=p_case_id;
  IF NOT FOUND THEN RAISE EXCEPTION '異議申し立てが見つかりません'; END IF;
  SELECT * INTO v_app FROM public.lesson_applications WHERE id=v_app.id FOR UPDATE;
  SELECT * INTO v_case FROM public.lesson_completion_dispute_cases WHERE id=p_case_id FOR UPDATE;
  IF v_case.status <> 'in_progress' THEN RAISE EXCEPTION '対応中ではありません'; END IF;

  IF p_action_type = 'incomplete' THEN
    UPDATE public.lesson_applications
    SET teacher_completion_reported_at=NULL, student_completion_reported_at=NULL,
        completed_at=NULL, completion_disputed_at=NULL,
        completion_disputed_by=NULL, completion_dispute_reason=NULL
    WHERE id=v_app.id;
  ELSIF p_action_type = 'completed' THEN
    UPDATE public.lesson_applications
    SET completed_at=COALESCE(completed_at,now()),
        completion_disputed_at=NULL, completion_disputed_by=NULL,
        completion_dispute_reason=NULL
    WHERE id=v_app.id;
    PERFORM public.enqueue_lesson_completion_notifications(v_app.id);
  END IF;

  IF p_action_type IN ('incomplete','completed') THEN
    UPDATE public.lesson_completion_dispute_cases
    SET status='resolved', resolved_at=now(), resolved_by_line_user_id=p_admin_line_user_id,
        resolution_note=btrim(p_note), resolution_source='admin', updated_at=now()
    WHERE id=p_case_id;
  ELSIF p_action_type IN ('started','hold') THEN
    UPDATE public.lesson_completion_dispute_cases SET updated_at=now() WHERE id=p_case_id;
  END IF;

  INSERT INTO public.lesson_completion_dispute_admin_actions
    (case_id, admin_line_user_id, action_type, note)
  VALUES (p_case_id, p_admin_line_user_id, p_action_type, btrim(p_note))
  RETURNING id INTO v_action_id;
  RETURN jsonb_build_object('success',true,'actionId',v_action_id,'actionType',p_action_type);
END;
$function$;

REVOKE ALL ON FUNCTION public.enqueue_lesson_completion_notifications(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_lesson_completion(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auto_complete_lessons() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_lesson_completion_dispute(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.manage_lesson_completion_dispute_case(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_lesson_completion_notifications(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_lesson_completion(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.auto_complete_lessons() TO service_role;
GRANT EXECUTE ON FUNCTION public.report_lesson_completion_dispute(uuid,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.manage_lesson_completion_dispute_case(uuid,text,text,text) TO service_role;

COMMIT;
