# DOWNLYX Neon + Vercel migration

This folder contains the PostgreSQL schema and durable queue-claim migrations
for moving DOWNLYX application data from Firestore to Neon. The database
foundation is present, but the application has **not** completed its runtime
cutover: server/storage/userDataStore.ts still uses Firestore and
MediaWorkerManager still stores jobs in process memory.

## Target deployment

- Vercel: static Vite frontend.
- API service: Express API, authentication, validation, and job management.
- Neon Postgres: user history/preferences and durable download-job records.
- Firebase Authentication: retain for identity and ID-token verification.
- Private object storage: completed media files; never expose the bucket publicly.
- Dedicated worker host/container: isolated media retrieval, FFmpeg/FFprobe,
  queue consumption, and restricted network egress. Do not run long media jobs
  in Vercel Functions.

## Database setup

Apply migrations with a privileged migration/owner connection. Never use that
connection string in the API runtime or in a VITE_* variable.

1. Create or select the DOWNLYX Neon project and database.
2. Apply 001_initial_schema.sql using the migration/owner role.
3. Create the downlyx_runtime role before applying migration 002. Generate a
   unique password in the Neon console or a secrets manager; do not commit it.

   Example (replace the placeholder outside source control):

   ```sql
   CREATE ROLE downlyx_runtime LOGIN PASSWORD '<generated-secret>';
   GRANT CONNECT ON DATABASE neondb TO downlyx_runtime;
   GRANT USAGE ON SCHEMA public TO downlyx_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.downlyx_user_data TO downlyx_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.downlyx_download_jobs TO downlyx_runtime;
   ```

4. Apply 002_durable_queue_claim.sql using the migration/owner role.
   It fails early if downlyx_runtime does not exist, adds queue lease,
   retry, cancellation and object metadata columns, creates queue indexes, and
   installs claim_downlyx_download_job. The function runs with
   invoker privileges; PUBLIC execution is revoked and only downlyx_runtime
   is granted EXECUTE.
5. Run tests/postgres/queue-claim.integration.sql against an isolated
   test branch or disposable PostgreSQL database after both migrations.
6. Add the runtime connection string as server-side DATABASE_URL on the API
   host. Use the downlyx_runtime role, not the owner.
7. Keep the existing Firestore data until the migration and reconciliation
   script has copied and verified user records. Do not delete the old
   collection as part of the first deployment.

## Cutover sequence

1. Complete and test the Postgres-backed user-data adapter for browser profiles,
   download history, and activity endpoints. The API history/preferences adapter
   is implemented behind `DOWNLYX_DATA_STORE=postgres`; keep Firestore as the
   default until the full browser-data cutover is ready.
2. Add a one-time, resumable migration from both Firestore databases: the
   default database's `downlyxUserData` history/preferences and the named
   database's `users/{uid}` profile, downloads, and activity subcollections.
   Use stable Firebase UIDs, reconcile duplicate history entries, preserve
   preferences/profile data, and report counts/checksums for each source.
3. Implement durable job persistence in the API and a separate queue-consuming
   worker. The worker must claim jobs through the database function, renew
   leases, observe cancellation, and persist terminal results.
4. Upload completed files to private object storage and store only object keys
   and verified metadata in PostgreSQL. Use short-lived authorized download
   URLs or an authenticated streaming endpoint.
5. Deploy the worker with restricted outbound networking, resource limits,
   non-root execution, and a bounded scratch volume.
6. Configure Vercel's VITE_API_BASE_URL to the deployed API origin;
   configure the API CORS allowlist for exact production and preview origins.
7. Run authenticated smoke tests (analyze, enqueue, status, cancel, download,
   history/preferences, account deletion) before switching traffic.
8. Monitor errors and job completion, then retire Firestore only after a
   verified rollback window.

## Current status

The Neon project, production branch, initial tables, runtime role, queue lease
columns, and private downlyx-media bucket have been provisioned. The production
database currently has the durable queue claim function, but the application
does not yet use it. The migration files and integration tests in this
repository must be kept aligned with the provisioned database before cutover.

The API's user-data adapter, queue/worker runtime integration, Firestore data
migration, API host, and production environment variables still need
implementation/configuration. Vercel's Git-linked frontend project exists but
has no project environment variables configured. A ready Vercel deployment is
not evidence that the API or media worker is live.
