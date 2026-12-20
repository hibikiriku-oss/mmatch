ALTER TABLE public.users
  ADD COLUMN member_id text;

UPDATE public.users
SET member_id = upper(left(replace(id::text, '-', ''), 8));

ALTER TABLE public.users
  ALTER COLUMN member_id SET NOT NULL;

ALTER TABLE public.users
  ADD CONSTRAINT users_member_id_key UNIQUE (member_id);

ALTER TABLE public.users
  ADD CONSTRAINT users_member_id_format_check
  CHECK (member_id ~ '^[0-9A-F]{8,32}$');
