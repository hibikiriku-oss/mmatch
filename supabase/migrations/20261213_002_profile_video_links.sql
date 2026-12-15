-- External video links for performer/facility profiles.
-- Apply manually after reviewing; never executed by deployment.
BEGIN;

CREATE TABLE public.profile_video_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  profile_type text NOT NULL CHECK (profile_type IN ('performer','facility')),
  profile_id uuid NOT NULL,
  video_url text NOT NULL CHECK (char_length(video_url) BETWEEN 12 AND 2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(profile_type, profile_id)
);

ALTER TABLE public.profile_video_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.profile_video_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profile_video_links TO service_role;

CREATE TRIGGER trg_global_mutation_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.profile_video_links
  FOR EACH STATEMENT EXECUTE FUNCTION public.acquire_global_mutation_gate_trigger();

COMMIT;
