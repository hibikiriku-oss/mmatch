-- Indexes for facility-owned request lists, request match history, and open performer search.
-- Partial predicates keep the indexes focused on rows used by the listing APIs.

CREATE INDEX IF NOT EXISTS idx_performance_requests_facility_active_date
  ON public.performance_requests (facility_id, performance_date ASC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_matches_request_matched_at_desc
  ON public.matches (request_id, matched_at DESC)
  INCLUDE (id, status, performance_status, completed_at);

CREATE INDEX IF NOT EXISTS idx_performance_requests_open_deadline_created
  ON public.performance_requests (application_deadline, created_at DESC)
  WHERE status = 'open' AND deleted_at IS NULL;
