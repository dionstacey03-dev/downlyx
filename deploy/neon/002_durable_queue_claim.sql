-- DOWNLYX durable queue claim primitive.
-- Requires deploy/neon/001_initial_schema.sql and the lease columns added in
-- the production database baseline. Execute as the migration owner.
--
-- Claims exactly one eligible job in a single statement. FOR UPDATE SKIP
-- LOCKED prevents concurrent workers from claiming the same row. Expired
-- leases are reclaimable until max_attempts is reached; exhausted leases are
-- marked failed. Worker IDs and leases are persisted in Postgres.

CREATE OR REPLACE FUNCTION public.claim_downlyx_download_job(
  p_worker_id TEXT,
  p_lease_seconds INTEGER DEFAULT 180
)
RETURNS SETOF public.downlyx_download_jobs
LANGUAGE sql
SECURITY INVOKER
SET search_path = public
AS $function$
  WITH exhausted AS (
    UPDATE public.downlyx_download_jobs
       SET status = 'failed',
           error_code = 'worker_lease_expired',
           worker_id = NULL,
           lease_expires_at = NULL,
           updated_at = now()
     WHERE status IN ('processing', 'verifying')
       AND lease_expires_at <= now()
       AND attempts >= max_attempts
    RETURNING job_id
  ),
  candidate AS (
    SELECT job_id
      FROM public.downlyx_download_jobs
     WHERE (
       status = 'queued' AND next_attempt_at <= now()
     ) OR (
       status IN ('processing', 'verifying')
       AND lease_expires_at <= now()
       AND attempts < max_attempts
     )
     ORDER BY next_attempt_at ASC, created_at ASC
     FOR UPDATE SKIP LOCKED
     LIMIT 1
  )
  UPDATE public.downlyx_download_jobs AS job
     SET status = 'processing',
         worker_id = p_worker_id,
         lease_expires_at = now() + make_interval(
           secs => GREATEST(30, LEAST(p_lease_seconds, 900))
         ),
         attempts = job.attempts + 1,
         updated_at = now()
    FROM candidate
   WHERE job.job_id = candidate.job_id
  RETURNING job.*;
$function$;

REVOKE ALL ON FUNCTION public.claim_downlyx_download_job(TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_downlyx_download_job(TEXT, INTEGER) TO downlyx_runtime;
