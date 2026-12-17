-- The facility request list only needs currently active matches to derive its display status.
-- Keep this partial index small by excluding cancelled/closed history rows.

CREATE INDEX IF NOT EXISTS idx_matches_active_request_id
  ON public.matches (request_id)
  WHERE status = 'active';
