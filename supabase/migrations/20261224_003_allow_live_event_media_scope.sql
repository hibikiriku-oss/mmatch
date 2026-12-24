-- Permit the live_event scope already supported by the media API and UI.
ALTER TABLE public.media_assets
  DROP CONSTRAINT IF EXISTS media_assets_scope_type_check;

ALTER TABLE public.media_assets
  ADD CONSTRAINT media_assets_scope_type_check
  CHECK (scope_type = ANY (ARRAY[
    'performer_profile',
    'facility_profile',
    'performance_request',
    'lesson_offer',
    'live_event'
  ]::text[]));
