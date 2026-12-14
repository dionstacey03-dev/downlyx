-- Run as downlyx_runtime after migrations 001-003.
DO $$
DECLARE
  v_profile JSONB;
  v_download JSONB;
  v_activity JSONB;
BEGIN
  INSERT INTO public.downlyx_user_profiles (user_id, profile)
  VALUES ('qa-user', jsonb_build_object('displayName', 'QA User', 'email', 'qa@example.test'))
  ON CONFLICT (user_id) DO UPDATE SET profile = EXCLUDED.profile, updated_at = now();

  SELECT profile INTO v_profile
    FROM public.downlyx_user_profiles
   WHERE user_id = 'qa-user';
  IF v_profile ->> 'displayName' <> 'QA User' THEN
    RAISE EXCEPTION 'profile JSONB round-trip failed';
  END IF;

  INSERT INTO public.downlyx_user_download_history
    (owner_id, download_id, payload, created_at, updated_at)
  VALUES (
    'qa-user', 'qa-download',
    jsonb_build_object('url', 'https://cdn.example.test/qa.mp4', 'status', 'completed'),
    now(), now()
  )
  ON CONFLICT (owner_id, download_id)
  DO UPDATE SET payload = EXCLUDED.payload, updated_at = now();

  SELECT payload INTO v_download
    FROM public.downlyx_user_download_history
   WHERE owner_id = 'qa-user' AND download_id = 'qa-download';
  IF v_download ->> 'status' <> 'completed' THEN
    RAISE EXCEPTION 'download history JSONB round-trip failed';
  END IF;

  INSERT INTO public.downlyx_user_activity
    (owner_id, activity_id, payload, created_at)
  VALUES (
    'qa-user', 'qa-activity',
    jsonb_build_object('action', 'download_completed', 'details', jsonb_build_object('format', 'mp4')),
    now()
  )
  ON CONFLICT (owner_id, activity_id) DO NOTHING;

  SELECT payload INTO v_activity
    FROM public.downlyx_user_activity
   WHERE owner_id = 'qa-user' AND activity_id = 'qa-activity';
  IF v_activity ->> 'action' <> 'download_completed' THEN
    RAISE EXCEPTION 'activity JSONB round-trip failed';
  END IF;

  DELETE FROM public.downlyx_user_profiles WHERE user_id = 'qa-user';
  DELETE FROM public.downlyx_user_download_history WHERE owner_id = 'qa-user';
  DELETE FROM public.downlyx_user_activity WHERE owner_id = 'qa-user';
END
$$;
