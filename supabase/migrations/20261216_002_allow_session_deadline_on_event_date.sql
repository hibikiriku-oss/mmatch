BEGIN;

ALTER TABLE public.performance_requests
  DROP CONSTRAINT IF EXISTS performance_requests_deadline_before_performance;

ALTER TABLE public.performance_requests
  ADD CONSTRAINT performance_requests_deadline_before_performance
  CHECK (
    CASE
      WHEN request_type = 'session'
        THEN application_deadline <= performance_date
      ELSE application_deadline < performance_date
    END
  );

NOTIFY pgrst, 'reload schema';

COMMIT;
