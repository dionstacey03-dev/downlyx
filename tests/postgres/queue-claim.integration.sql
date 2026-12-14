-- Integration regression tests for the durable DOWNLYX job-claim function.
-- Run after migrations against an isolated PostgreSQL database as downlyx_runtime.
-- The DO block is atomic; it explicitly cleans up fixture rows before returning.
DO $$
DECLARE
  v_job_id UUID;
  v_job public.downlyx_download_jobs%ROWTYPE;
BEGIN
  -- Invalid worker IDs and invalid lease durations fail closed.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/a.mp4"}');

  BEGIN
    PERFORM * FROM public.claim_downlyx_download_job(NULL, 180);
    RAISE EXCEPTION 'expected null worker ID to be rejected';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.claim_downlyx_download_job('qa-worker', 3601);
    RAISE EXCEPTION 'expected out-of-range lease duration to be rejected';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.claim_downlyx_download_job('   ', 180);
    RAISE EXCEPTION 'expected whitespace worker ID to be rejected';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  BEGIN
    PERFORM * FROM public.claim_downlyx_download_job('qa-worker', 29);
    RAISE EXCEPTION 'expected too-short lease duration to be rejected';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;

  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'queued' OR v_job.worker_id IS NOT NULL OR v_job.attempts <> 0 THEN
    RAISE EXCEPTION 'invalid claim arguments mutated a queued job';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- Exhausted queued jobs fail; cancellation requests finalize when no worker owns a live lease.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, attempts, max_attempts)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/b.mp4"}', 3, 3);

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN RAISE EXCEPTION 'claim function returned an exhausted queued job'; END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'failed' OR v_job.error_code <> 'worker_attempts_exhausted' OR v_job.attempts <> 3 THEN
    RAISE EXCEPTION 'exhausted queued job was not marked failed';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, cancel_requested_at)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/c.mp4"}', now());

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN RAISE EXCEPTION 'claim function returned a cancellation-requested job'; END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'cancelled' OR v_job.attempts <> 0 OR v_job.worker_id IS NOT NULL THEN
    RAISE EXCEPTION 'queued cancellation request was not finalized';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- A live worker keeps ownership while it handles a cancellation request.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, worker_id, lease_expires_at, attempts, cancel_requested_at)
  VALUES (
    v_job_id, 'qa-owner', 'processing',
    '{"url":"https://cdn.example.test/cancel-active.mp4"}',
    'active-worker', now() + interval '1 hour', 1, now()
  );
  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN RAISE EXCEPTION 'claim function returned a live cancellation-requested job'; END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'processing' OR v_job.worker_id <> 'active-worker' THEN
    RAISE EXCEPTION 'live cancellation request stole an active worker lease';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- If the worker dies after cancellation, an expired lease is finalized as cancelled.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, worker_id, lease_expires_at, attempts, cancel_requested_at)
  VALUES (
    v_job_id, 'qa-owner', 'processing',
    '{"url":"https://cdn.example.test/cancel-expired.mp4"}',
    'dead-worker', now() - interval '1 second', 1, now()
  );
  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN RAISE EXCEPTION 'claim function returned an expired cancellation-requested job'; END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'cancelled' OR v_job.worker_id IS NOT NULL OR v_job.lease_expires_at IS NOT NULL THEN
    RAISE EXCEPTION 'expired cancellation request was not finalized';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- Backoff timestamps are respected.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, next_attempt_at)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/f.mp4"}', now() + interval '1 hour');

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN RAISE EXCEPTION 'claim function ignored next_attempt_at'; END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- Legacy processing rows without lease metadata are recoverable.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, worker_id, lease_expires_at, attempts)
  VALUES (
    v_job_id, 'qa-owner', 'processing',
    '{"url":"https://cdn.example.test/legacy-lease.mp4"}',
    'legacy-worker', NULL, 0
  );
  SELECT * INTO v_job FROM public.claim_downlyx_download_job('recovery-worker', 180);
  IF NOT FOUND OR v_job.job_id <> v_job_id OR v_job.worker_id <> 'recovery-worker' OR v_job.attempts <> 1 THEN
    RAISE EXCEPTION 'legacy processing row without a lease was not recovered';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- A valid worker claims one eligible job and receives a bounded lease.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/d.mp4"}');

  SELECT * INTO v_job FROM public.claim_downlyx_download_job(' qa-worker ', 900);
  IF NOT FOUND OR v_job.job_id <> v_job_id THEN
    RAISE EXCEPTION 'valid worker did not claim the eligible job';
  END IF;
  IF v_job.status <> 'processing' OR v_job.worker_id <> 'qa-worker' OR v_job.attempts <> 1 THEN
    RAISE EXCEPTION 'claimed job state is incorrect';
  END IF;
  IF v_job.lease_expires_at <= now() OR v_job.lease_expires_at > now() + interval '16 minutes' THEN
    RAISE EXCEPTION 'worker lease is missing or exceeds the configured maximum';
  END IF;

  -- Expired leases are reclaimed once, with the attempt count incremented.
  UPDATE public.downlyx_download_jobs
     SET lease_expires_at = now() - interval '1 second',
         next_attempt_at = now() + interval '1 hour'
   WHERE job_id = v_job_id;

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker-2', 60);
  IF NOT FOUND OR v_job.job_id <> v_job_id OR v_job.worker_id <> 'qa-worker-2' OR v_job.attempts <> 2 THEN
    RAISE EXCEPTION 'expired lease was not reclaimed correctly';
  END IF;

  -- An expired lease at max_attempts becomes failed and is never reclaimed.
  UPDATE public.downlyx_download_jobs
     SET lease_expires_at = now() - interval '1 second',
         next_attempt_at = now() - interval '1 second',
         attempts = max_attempts
   WHERE job_id = v_job_id;

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker-3', 60);
  IF FOUND THEN RAISE EXCEPTION 'claim function returned a lease-exhausted job'; END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'failed' OR v_job.error_code <> 'worker_lease_expired' THEN
    RAISE EXCEPTION 'exhausted worker lease was not marked failed';
  END IF;

  DELETE FROM public.downlyx_download_jobs WHERE owner_id = 'qa-owner';
END;
$$;
