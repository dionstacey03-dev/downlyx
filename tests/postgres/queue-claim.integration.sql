-- Integration regression tests for the durable DOWNLYX job-claim function.
-- Run against an isolated Neon branch or PostgreSQL test database after migrations.
-- The enclosing DO block runs in one transaction; test rows are rolled back automatically.
DO $$
DECLARE
  v_job_id UUID;
  v_job public.downlyx_download_jobs%ROWTYPE;
BEGIN
  -- Invalid worker IDs must fail closed without claiming or mutating work.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/a.mp4"}');

  BEGIN
    PERFORM * FROM public.claim_downlyx_download_job(NULL, 180);
    RAISE EXCEPTION 'expected null worker ID to be rejected';
  EXCEPTION WHEN SQLSTATE '22023' THEN
    NULL;
  END;

  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'queued' OR v_job.worker_id IS NOT NULL OR v_job.attempts <> 0 THEN
    RAISE EXCEPTION 'invalid worker ID mutated a queued job';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- Exhausted queued jobs must never be claimed again.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, attempts, max_attempts)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/b.mp4"}', 3, 3);

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN
    RAISE EXCEPTION 'claim function returned an exhausted queued job';
  END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'queued' OR v_job.attempts <> 3 THEN
    RAISE EXCEPTION 'exhausted queued job was mutated unexpectedly';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- Cancellation requests must prevent a queued job from being claimed.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request, cancel_requested_at)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/c.mp4"}', now());

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 180);
  IF FOUND THEN
    RAISE EXCEPTION 'claim function returned a cancellation-requested job';
  END IF;
  SELECT * INTO v_job FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
  IF v_job.status <> 'queued' OR v_job.attempts <> 0 THEN
    RAISE EXCEPTION 'cancellation-requested job was mutated unexpectedly';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;

  -- A valid worker claims one eligible job and receives a bounded lease.
  v_job_id := gen_random_uuid();
  INSERT INTO public.downlyx_download_jobs
    (job_id, owner_id, status, request)
  VALUES (v_job_id, 'qa-owner', 'queued', '{"url":"https://cdn.example.test/d.mp4"}');

  SELECT * INTO v_job FROM public.claim_downlyx_download_job('qa-worker', 999999);
  IF NOT FOUND OR v_job.job_id <> v_job_id THEN
    RAISE EXCEPTION 'valid worker did not claim the eligible job';
  END IF;
  IF v_job.status <> 'processing' OR v_job.worker_id <> 'qa-worker' OR v_job.attempts <> 1 THEN
    RAISE EXCEPTION 'claimed job state is incorrect';
  END IF;
  IF v_job.lease_expires_at <= now() OR v_job.lease_expires_at > now() + interval '16 minutes' THEN
    RAISE EXCEPTION 'worker lease is missing or exceeds the configured maximum';
  END IF;
  DELETE FROM public.downlyx_download_jobs WHERE job_id = v_job_id;
END;
$$;
