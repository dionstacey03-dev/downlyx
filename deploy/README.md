# DOWNLYX deployment notes

## Current runtime architecture

- **Vercel:** static Vite frontend only.
- **API:** Express application in `server.ts`, deployed separately as a Docker
  web service. It verifies Firebase ID tokens and owns authenticated user-data
  endpoints.
- **User data:** browser profile/download/activity and API history/preferences
  use Firestore by default. PostgreSQL adapters for all these areas are
  implemented behind `DOWNLYX_DATA_STORE=postgres`; switch only after the
  Firestore migration is complete and reconciled.
- **Media jobs:** `MediaWorkerManager` still keeps active job state in an
  in-memory map and launches child processes inside the API container.
- **Standalone worker image:** `deploy/Dockerfile.worker` is currently a
  child-process runner, not a durable queue consumer. It is not ready to deploy
  as an independent background worker.
- **Object storage:** the private Neon Storage bucket exists, but the app does
  not yet upload completed media to it or issue authenticated presigned URLs.

A successful Vercel deployment is not a live DOWNLYX media service. The API,
durable queue, worker, and private object-storage flow must all be deployed and
verified separately.

## API container build and configuration

The repository-root `Dockerfile` builds the Vite frontend and runs Express
using Bun. It currently includes FFmpeg because the API's in-process worker
manager launches local child processes.

Required server-side configuration:

1. Set a strong random `DOWNLYX_SESSION_SECRET` (at least 32 bytes).
2. Set `FIREBASE_PROJECT_ID` and the Firebase web API key
   `VITE_FIREBASE_API_KEY`. The web API key is public client configuration,
   not an authorization credential; restrict it in Google Cloud and configure
   Firebase authorized domains.
3. Enable Firebase Authentication and verify the email/password or OAuth
   providers used by the application.
4. Configure the host health check to use `/api/ready`; `/api/health` is a liveness-only endpoint. The API readiness check verifies the active user-data storage dependencies. Provide Firebase Admin credentials through the deployment's secret manager using `FIREBASE_SERVICE_ACCOUNT_JSON` (the full service-account JSON as one secret value). Its `project_id` must match `FIREBASE_PROJECT_ID`. Never commit the JSON or expose it to the Vite frontend.
   They are still needed for Firebase Auth Admin operations and the temporary
   Firestore migration/cleanup path. Never commit service-account JSON.
5. Set `DOWNLYX_DATA_STORE=firestore` until the resumable migration has been
   run and verified. For Neon mode, apply migrations 001-003, then set
   `DOWNLYX_DATA_STORE=postgres` and provide a pooled, least-privilege
   `DATABASE_URL` plus optional `DATABASE_POOL_MAX`. Never use a
   `VITE_*` prefix for database credentials.
6. While Firestore remains enabled, configure
   `FIRESTORE_CLIENT_DATABASE_ID` to the named database in
   `firebase-applet-config.json`. The API uses the default database for the
   legacy history/preferences adapter and the named database for browser
   profile/download/activity records. Local emulator mode uses the default
   database.
7. Set `DOWNLYX_ALLOWED_ORIGINS` to the exact Vercel frontend origins,
   comma-separated. Unconfigured browser origins are rejected.
8. Set `TRUST_PROXY=true` only when the API is behind the trusted Render
   reverse proxy that overwrites forwarding headers. The Express app trusts
   one proxy hop when enabled; do not expose the API directly with this flag.
9. Use a read-only root filesystem, non-root user, bounded writable
   `/tmp/downlyx-media-tmp`, and CPU/memory/PID limits. The current local
   worker still needs this scratch volume. The API handles SIGTERM/SIGINT by
   closing HTTP traffic, cancelling local jobs, and closing the Neon pool.

### Example local build

```sh
docker build \
  --build-arg VITE_FIREBASE_API_KEY="$VITE_FIREBASE_API_KEY" \
  --build-arg VITE_API_BASE_URL="$VITE_API_BASE_URL" \
  --build-arg VITE_API_MODE="$VITE_API_MODE" \
  -t downlyx-api .
```

## Vercel frontend configuration

Configure these Vercel environment variables for Production and the preview
environments that should access the API:

- `VITE_FIREBASE_API_KEY`: restricted Firebase web API key.
- `VITE_API_MODE=external`: use the separately hosted API.
- `VITE_API_BASE_URL`: HTTPS API origin, without an `/api` suffix.

On the API host, set `DOWNLYX_ALLOWED_ORIGINS` to the exact frontend origin(s),
for example `https://your-app.vercel.app`. Do not use wildcard origins with
authenticated endpoints.

The Vercel project does not host Express or FFmpeg. Do not point the frontend
at a preview URL as its production API.

## Firestore and Neon migration

See [the Neon migration runbook](neon/README.md). The browser now calls the
authenticated API; direct client access to `users` and
`downlyxUserData` collections is denied by `firestore.rules`. Firebase Admin
server operations bypass those rules and must continue enforcing ownership
using the verified token UID.

Do not switch `DOWNLYX_DATA_STORE` to PostgreSQL until the migration script
has copied and reconciled both Firestore databases. Do not delete Firestore
data during the first cutover.

## Remaining production blockers

1. Run and reconcile the resumable Firestore-to-Neon migration script against a Neon QA branch before production.
2. Replace the in-memory media job map with durable PostgreSQL job state in the
   API.
3. Run a separate worker service that atomically claims jobs, renews leases,
   handles cancellation/retries, and persists terminal results.
4. Integrate private Neon Storage uploads and short-lived authenticated
   download URLs. The bucket is not yet used by application code.
5. Add worker network egress restrictions, resource limits, and deployment
   smoke tests.
6. Deploy API and worker services, configure Vercel/API origins and secrets,
   and verify the full analyze → enqueue → process → download flow.

Until these are complete, DOWNLYX should be treated as a development/preview
application, not a production-ready multi-instance media-processing service.
