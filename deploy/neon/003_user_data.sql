-- DOWNLYX normalized browser-side user data migration.
-- Apply after 001_initial_schema.sql and 002_durable_queue_claim.sql.
-- These tables replace the named Firestore database's users/{uid} documents
-- and downloads/activity subcollections. Firestore remains the source of truth
-- until the resumable migration is verified and the API cutover is enabled.

CREATE TABLE IF NOT EXISTS public.downlyx_user_profiles (
  user_id TEXT PRIMARY KEY CHECK (char_length(user_id) BETWEEN 1 AND 256),
  profile JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(profile) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.downlyx_user_download_history (
  owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
  download_id TEXT NOT NULL CHECK (char_length(download_id) BETWEEN 1 AND 128),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, download_id)
);

CREATE TABLE IF NOT EXISTS public.downlyx_user_activity (
  owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
  activity_id TEXT NOT NULL CHECK (char_length(activity_id) BETWEEN 1 AND 128),
  payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, activity_id)
);

CREATE INDEX IF NOT EXISTS downlyx_user_downloads_owner_created_idx
  ON public.downlyx_user_download_history (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS downlyx_user_activity_owner_created_idx
  ON public.downlyx_user_activity (owner_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.downlyx_user_profiles,
            public.downlyx_user_download_history,
            public.downlyx_user_activity
  TO downlyx_runtime;
