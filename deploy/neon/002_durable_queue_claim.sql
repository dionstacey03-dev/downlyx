-- DOWNLYX durable queue claim primitive (hardened).
-- Apply after 001_initial_schema.sql using the migration/owner role.
-- The runtime role must exist before this migration is applied.
-- The function runs with invoker privileges; downlyx_runtime needs SELECT/UPDATE
-- on downlyx_download_jobs and receives EXECUTE only on this function.

DO $preflight$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'downlyx_runtime') THEN
    RAISE EXCEPTION 'Required role downlyx_runtime does not exist; create the least-privilege runtime role before applying this migration.';
  END IF;
END;
$preflight$;

ALTER TABLE public.downlyx_download_jobs
  ADD COLUMN IF NOT EXISTS worker_id TEXT,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS object_key TEXT,
  ADD COLUMN IF NOT EXISTS content_type TEXT,
  ADD COLUMN IF NOT EXISTS file_name TEXT,
  ADD COLUMN IF NOT EXISTS size_bytes BIGINT
    CHECK (size_bytes IS NULL OR size_bytes >= 0),
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3
    CHECK (max_attempts >= 0);

CREATE INDEX IF NOT EXISTS downlyx_jobs_claim_idx
  ON public.downlyx_download_jobs (next_attempt_at ASC, created_at ASC, job_id ASC)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS downlyx_jobs_lease_idx
  ON public.downlyx_download_jobs (lease_expires_at ASC)
  WHERE status IN ('processing', 'verifying');

CREATE INDEX IF NOT EXISTS downlyx_jobs_cancel_idx
  ON public.downlyx_download_jobs (lease_expires_at ASC, created_at ASC)
  WHERE cancel_requested_at IS NOT NULL
    AND status IN ('queued', 'processing', 'verifying');

CREATE INDEX IF NOT EXISTS downlyx_jobs_owner_status_idx
  ON public.downlyx_download_jobs (owner_id, status, created_at DESC);

CREATE OR REPLACE FUNCTION public.claim_downlyx_download_job(
  p_worker_id TEXT,
  p_lease_seconds INTEGER DEFAULT 180
)
RETURNS SETOF public.downlyx_download_jobs
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_worker_id TEXT := pg_catalog.btrim(p_worker_id);
BEGIN
  IF v_worker_id IS NULL
     OR v_worker_id = ''
     OR pg_catalog.char_length(v_worker_id) > 128 THEN
    RAISE EXCEPTION 'A non-empty worker ID of at most 128 characters is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_lease_seconds IS NOT NULL AND (p_lease_seconds < 30 OR p_lease_seconds > 900) THEN
    RAISE EXCEPTION 'Lease duration must be between 30 and 900 seconds.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH cancelled AS (
    -- A queued cancellation can complete immediately. A running job is only
    -- finalized here after its lease expires; an active worker owns stopping it.
    UPDATE public.downlyx_download_jobs
       SET status = 'cancelled',
           error_code = 'cancelled_by_user',
           worker_id = NULL,
           lease_expires_at = NULL,
           updated_at = pg_catalog.clock_timestamp()
     WHERE cancel_requested_at IS NOT NULL
       AND (
         status = 'queued'
         OR (
           status IN ('processing', 'verifying')
           AND (lease_expires_at IS NULL OR lease_expires_at <= pg_catalog.clock_timestamp())
         )
       )
    RETURNING job_id
  ),
  exhausted AS (
    UPDATE public.downlyx_download_jobs
       SET status = 'failed',
           error_code = CASE
             WHEN status = 'queued' THEN 'worker_attempts_exhausted'
             ELSE 'worker_lease_expired'
           END,
           worker_id = NULL,
           lease_expires_at = NULL,
           updated_at = pg_catalog.clock_timestamp()
     WHERE cancel_requested_at IS NULL
       AND (
         (status = 'queued' AND attempts >= max_attempts)
         OR (
           status IN ('processing', 'verifying')
           AND (lease_expires_at IS NULL OR lease_expires_at <= pg_catalog.clock_timestamp())
           AND attempts >= max_attempts
         )
       )
    RETURNING job_id
  ),
  candidate AS (
    SELECT job_id
      FROM public.downlyx_download_jobs
     WHERE cancel_requested_at IS NULL
       AND (
         (
           status = 'queued'
           AND next_attempt_at <= pg_catalog.clock_timestamp()
           AND attempts < max_attempts
         )
         OR (
           status IN ('processing', 'verifying')
           AND (lease_expires_at IS NULL OR lease_expires_at <= pg_catalog.clock_timestamp())
           AND attempts < max_attempts
         )
       )
     ORDER BY next_attempt_at ASC, created_at ASC, job_id ASC
     FOR UPDATE SKIP LOCKED
     LIMIT 1
  )
  UPDATE public.downlyx_download_jobs AS job
     SET status = 'processing',
         worker_id = v_worker_id,
         lease_expires_at = pg_catalog.clock_timestamp() + pg_catalog.make_interval(
           secs => GREATEST(30, LEAST(COALESCE(p_lease_seconds, 180), 900))
         ),
         attempts = job.attempts + 1,
         error_code = NULL,
         updated_at = pg_catalog.clock_timestamp()
    FROM candidate
   WHERE job.job_id = candidate.job_id
  RETURNING job.*;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_downlyx_download_job(TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_downlyx_download_job(TEXT, INTEGER) TO downlyx_runtime;
