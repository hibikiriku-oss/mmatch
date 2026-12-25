-- Existing favorites stay opted out; new favorites are explicitly created with notifications ON by the API.
BEGIN;
UPDATE public.favorites SET notification_enabled = false WHERE notification_enabled = true;
ALTER TABLE public.favorites ALTER COLUMN notification_enabled SET DEFAULT false;
COMMIT;
