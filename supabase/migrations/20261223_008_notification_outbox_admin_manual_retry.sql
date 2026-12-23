BEGIN;
CREATE TABLE IF NOT EXISTS public.line_notification_outbox_admin_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_id uuid NOT NULL REFERENCES public.line_notification_outbox(id) ON DELETE RESTRICT,
  admin_line_user_id text NOT NULL,
  action_type text NOT NULL CHECK (action_type IN ('manual_retry')),
  previous_attempt_count integer NOT NULL,
  previous_error text,
  note text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS line_notification_outbox_admin_actions_outbox_created_idx ON public.line_notification_outbox_admin_actions (outbox_id, created_at DESC);
ALTER TABLE public.line_notification_outbox_admin_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON public.line_notification_outbox_admin_actions FROM anon, authenticated;
CREATE OR REPLACE FUNCTION public.admin_retry_line_notification_outbox(p_id uuid,p_admin_line_user_id text,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $function$
DECLARE v_row public.line_notification_outbox%ROWTYPE;v_action_id uuid;
BEGIN
 IF p_id IS NULL OR NULLIF(btrim(p_admin_line_user_id),'') IS NULL OR p_note IS NULL OR length(btrim(p_note))<1 OR length(btrim(p_note))>1000 THEN RETURN jsonb_build_object('success',false,'errorMessage','入力内容が不正です');END IF;
 SELECT * INTO v_row FROM public.line_notification_outbox WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'errorMessage','通知が見つかりません');END IF;
 IF v_row.status<>'failed' THEN RETURN jsonb_build_object('success',false,'errorMessage','失敗状態の通知のみ再送できます','currentStatus',v_row.status);END IF;
 IF NULLIF(v_row.recipient_line_user_id,'') IS NULL OR v_row.recipient_line_user_id LIKE 'withdrawn:%' THEN RETURN jsonb_build_object('success',false,'errorMessage','通知先アカウントが無効のため再送できません');END IF;
 UPDATE public.line_notification_outbox SET status='pending',attempt_count=0,available_at=now(),locked_at=NULL,lease_token=NULL,last_error=NULL,failed_at=NULL WHERE id=p_id AND status='failed';
 INSERT INTO public.line_notification_outbox_admin_actions(outbox_id,admin_line_user_id,action_type,previous_attempt_count,previous_error,note) VALUES(p_id,p_admin_line_user_id,'manual_retry',v_row.attempt_count,v_row.last_error,btrim(p_note)) RETURNING id INTO v_action_id;
 RETURN jsonb_build_object('success',true,'actionId',v_action_id,'status','pending');
END;$function$;
REVOKE ALL ON FUNCTION public.admin_retry_line_notification_outbox(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_retry_line_notification_outbox(uuid,text,text) TO service_role;
COMMIT;