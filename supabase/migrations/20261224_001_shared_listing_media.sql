-- Allow multiple listing records to reference the same stored image object.
-- The storage object remains shared; media_assets rows represent per-listing references.
BEGIN;

ALTER TABLE public.media_assets
  DROP CONSTRAINT IF EXISTS media_assets_storage_path_key;

CREATE INDEX IF NOT EXISTS media_assets_active_storage_path_idx
  ON public.media_assets(storage_path)
  WHERE is_deleted = false;

COMMIT;
