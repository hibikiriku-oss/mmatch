ALTER TABLE public.group_chat_messages
  ADD COLUMN IF NOT EXISTS edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS group_chat_messages_room_live_created_idx
  ON public.group_chat_messages (room_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
