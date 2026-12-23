-- Rollback for 20261222_001_group_chat_engine.sql
-- WARNING: This permanently deletes all group chat rooms, membership records,
-- and messages created by this feature. Use only before retaining real chat data.

BEGIN;

DROP TRIGGER IF EXISTS trg_guard_group_chat_message_insert
  ON public.group_chat_messages;

DROP TRIGGER IF EXISTS trg_snapshot_cancelled_live_event_chat_members
  ON public.live_event_participants;

DROP FUNCTION IF EXISTS public.guard_group_chat_message_insert();
DROP FUNCTION IF EXISTS public.snapshot_cancelled_live_event_chat_members();

DROP TABLE IF EXISTS public.group_chat_messages;
DROP TABLE IF EXISTS public.group_chat_members;
DROP TABLE IF EXISTS public.group_chat_rooms;

COMMIT;
