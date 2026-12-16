-- Speed up the public performer request listing for its common filters and sort orders.
-- Partial indexes keep the active/open listing indexes smaller as request history grows.

CREATE INDEX IF NOT EXISTS idx_performance_requests_open_type_created
  ON public.performance_requests (request_type, created_at DESC, id DESC)
  WHERE status = 'open' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_performance_requests_open_type_date_created
  ON public.performance_requests (request_type, performance_date ASC, created_at DESC, id DESC)
  WHERE status = 'open' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_performance_requests_open_instruments_gin
  ON public.performance_requests USING GIN (instruments)
  WHERE status = 'open' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_performance_requests_open_genres_gin
  ON public.performance_requests USING GIN (genres)
  WHERE status = 'open' AND deleted_at IS NULL;
