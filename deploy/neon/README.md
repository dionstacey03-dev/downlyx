# DOWNLYX Neon + Vercel migration

This folder contains the PostgreSQL schema, user-data adapters, and durable
queue-claim foundation for moving DOWNLYX application data from Firestore to
Neon. The authenticated browser user-data API and PostgreSQL adapters are
implemented behind a feature flag. The resumable data migration and durable
media-job runtime are not complete, so production must remain on Firestore
until those phases are verified.

## Target deployment

- Vercel: static Vite frontend.
- API service: Express API, Firebase ID-token verification, validation, and
  authenticated user-data endpoints.
- Neon Postgres: user history/preferences, profiles, download history, activity,
  and durable download-job records.
- Firebase Authentication: retain for identity and ID-token verification.
- Private object storage: completed media files; never expose the bucket publicly.
- Dedicated worker host/container: isolated media retrieval, FFmpeg/FFprobe,
  queue consumption, and restricted network egress. Do not run long media jobs
  in Vercel Functions.

## Database setup

Apply migrations with a privileged migration/owner connection. Never use that
connection string in the API runtime or in a VITE_* variable.

1. Create or select the DOWNLYX Neon project and database.
2. Apply `001_initial_schema.sql` using the migration/owner role.
3. Create the `downlyx_runtime` role before applying migrations 002 and 003.
   Generate a unique password in the Neon console or a secrets manager; do not
   commit it.

   Example (replace the placeholder outside source control):

   ```sql
   CREATE ROLE downlyx_runtime LOGIN PASSWORD '<generated-secret>';
   GRANT CONNECT ON DATABASE neondb TO downlyx_runtime;
   GRANT USAGE ON SCHEMA public TO downlyx_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.downlyx_user_data TO downlyx_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.downlyx_download_jobs TO downlyx_runtime;
   ```

4. Apply `002_durable_queue_claim.sql` and `003_user_data.sql` using the
   migration/owner role. Migration 002 installs the invoker-privilege queue
   claim function, lease/retry/cancellation metadata, and queue indexes.
   Migration 003 creates the profile, download-history, and activity tables
   and grants the runtime role access.
5. Run `tests/postgres/queue-claim.integration.sql`,
   `tests/postgres/user-data.integration.sql`, and
   `bun run test:postgres` against an isolated test branch or disposable
   PostgreSQL database after all migrations.
6. Add the pooled runtime connection string as server-side `DATABASE_URL` on
   the API and worker hosts. Use the `downlyx_runtime` role, not the owner.
   `DATABASE_POOL_MAX` controls the bounded API connection pool.
7. Keep both Firestore databases intact until the migration and reconciliation
   script has copied and verified all user records. Do not delete the old
   collections as part of the first deployment.

## Cutover sequence

1. The authenticated user-data API and PostgreSQL adapters are implemented for
   history, preferences, profiles, download history, and activity. The default
   remains Firestore; keep `DOWNLYX_DATA_STORE=firestore` until the migration
   is verified.
2. Run the resumable migration script against a Neon QA branch first. Preview
   with `bun run migrate:firestore-to-neon`; apply with
   `bun run migrate:firestore-to-neon -- --apply`. The script reads the default
   database's `downlyxUserData` history/preferences and the named database's
   `users/{uid}` profile, downloads, and activity subcollections. It preserves
   Firebase UIDs, document IDs, and timestamps, reports per-source checksums,
   and never deletes Firestore records. The default mode is insert-only;
   `--overwrite` is an explicit destructive-to-Neon option and should be used
   only when Firestore is confirmed as the source of truth.
3. Compare the script's source counts/checksums with Neon row counts, review
   skipped conflicts, run authenticated read/write smoke tests against Neon,
   and only then switch the API and worker to `DOWNLYX_DATA_STORE=postgres`.
4. Implement durable job persistence in the API and a separate queue-consuming
   worker. The worker must claim jobs through the database function, renew
   leases, observe cancellation, and persist terminal results.
5. Upload completed files to private object storage and store only object keys
   and verified metadata in PostgreSQL. Use short-lived authorized download
   URLs or an authenticated streaming endpoint.
6. Deploy the worker with restricted outbound networking, resource limits,
   non-root execution, and a bounded scratch volume.
7. Configure Vercel's `VITE_API_BASE_URL` to the deployed API origin; configure
   the API CORS allowlist for exact production and preview origins.
8. Run authenticated smoke tests (analyze, enqueue, status, cancel, download,
   history/preferences, profile, activity, and account deletion) before
   switching traffic.
9. Monitor errors and job completion, then retire Firestore only after a
   verified rollback window.

## Current status

The Neon project, production branch, initial tables, runtime role, and private
`downlyx-media` bucket exist. The production branch still has an earlier
version of the queue-claim function; the latest cancellation, lease-recovery,
and retry-exhaustion fixes in migration 002 have not been applied to the Neon
production branch. Migration 003 and the new PostgreSQL adapters also need to
be verified against the Neon QA branch before production cutover.

The authenticated user-data API now routes browser profile/download/activity
operations through the Express API. Firestore client rules deny direct browser
access. Both Firestore and Neon adapters are available behind
`DOWNLYX_DATA_STORE`, which defaults to Firestore. A resumable, insert-only by
default Firestore-to-Neon migration script with per-source checksums is
implemented but has not yet been run or reconciled against the Neon QA branch.
The durable job runtime, private object-storage upload/download flow, API host,
worker service, and production environment variables remain outstanding.

The Render workspace currently has no DOWNLYX API or worker service. The
Vercel project exists but has no API environment variables configured. A
successful static frontend deployment is not evidence that the API or media
worker is live.
