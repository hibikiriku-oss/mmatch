CREATE TABLE IF NOT EXISTS public.lobby_content_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  title text NOT NULL DEFAULT '登録申請を受け付けました',
  message text NOT NULL DEFAULT '現在、管理者による確認待ちです。承認されると、演奏マッチングの各機能をご利用いただけます',
  note text NOT NULL DEFAULT '承認されるまでは、募集・応募・メッセージなどの通常機能は利用できません。この画面を閉じても申請状態は保持されます',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_line_user_id text
);

ALTER TABLE public.lobby_content_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.lobby_content_settings FROM anon, authenticated;
GRANT ALL ON TABLE public.lobby_content_settings TO service_role;

INSERT INTO public.lobby_content_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;
