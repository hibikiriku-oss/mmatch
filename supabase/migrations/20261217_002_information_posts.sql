BEGIN;
SELECT pg_advisory_xact_lock(2147483000, 20261116);
DO $preflight$
BEGIN
 IF to_regclass('public.users') IS NULL THEN RAISE EXCEPTION 'public.users is missing'; END IF;
 IF to_regprocedure('public.acquire_global_mutation_gate_trigger()') IS NULL THEN RAISE EXCEPTION 'Global mutation gate trigger function is missing'; END IF;
 IF to_regclass('storage.buckets') IS NULL OR to_regclass('storage.objects') IS NULL THEN RAISE EXCEPTION 'Supabase Storage schema is missing'; END IF;
 IF to_regclass('public.information_posts') IS NOT NULL THEN RAISE EXCEPTION 'public.information_posts already exists; inspect before applying'; END IF;
END;
$preflight$;
CREATE TABLE public.information_posts(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 120),
 body text NOT NULL CHECK(length(btrim(body)) BETWEEN 1 AND 10000),
 image_paths text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK(cardinality(image_paths)<=5),
 is_published boolean NOT NULL DEFAULT false,
 published_at timestamptz,
 created_by_user_id uuid NOT NULL REFERENCES public.users(id),
 updated_by_user_id uuid NOT NULL REFERENCES public.users(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT information_posts_publish_state_check CHECK((is_published AND published_at IS NOT NULL) OR (NOT is_published AND published_at IS NULL))
);
CREATE INDEX information_posts_public_created_idx ON public.information_posts(created_at DESC) WHERE is_published=true;
CREATE INDEX information_posts_admin_created_idx ON public.information_posts(created_at DESC);
ALTER TABLE public.information_posts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.information_posts FROM PUBLIC,anon,authenticated;
GRANT ALL ON TABLE public.information_posts TO service_role;
CREATE TRIGGER trg_global_mutation_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.information_posts FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('information-attachments','information-attachments',false,1048576,ARRAY['image/jpeg','image/png','image/webp']::text[])
ON CONFLICT(id) DO UPDATE SET public=false,file_size_limit=EXCLUDED.file_size_limit,allowed_mime_types=EXCLUDED.allowed_mime_types;
NOTIFY pgrst,'reload schema';
COMMIT;
