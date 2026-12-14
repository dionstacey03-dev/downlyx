# DOWNLYX

DOWNLYX is a media utility web application for analyzing URLs and securely processing user-owned or authorized media from supported platforms and direct media links.

## Technology

- React, TypeScript, Vite, and Tailwind CSS
- Express API
- Firebase Authentication for identity and ID-token verification
- Firebase Authentication for identity; authenticated user-data API backed by Firestore or Neon PostgreSQL via `DOWNLYX_DATA_STORE`
- FFmpeg/FFprobe and isolated child processes for media processing
- Docker for API deployment

## Development

Requirements: Node.js, Bun, FFmpeg/FFprobe, and Firebase project configuration for authenticated API workflows. For isolated local development, copy `.env.example` to `.env`, set a real local `DOWNLYX_SESSION_SECRET`, and start both Firebase emulators before the app:

```bash
firebase --config firebase.emulator.json emulators:start --only auth,firestore
bun install --frozen-lockfile
bun run dev
```

The browser and Admin SDKs can connect to the local Auth and Firestore emulators using the optional emulator variables in `.env`. Emulator bindings are ignored in production builds. The development server runs the Express API and frontend workflow as configured by the repository.

## Validation

```bash
bun run lint
bun run test
bun run build
```

The test suite includes URL validation, authentication emulator integration, user isolation, download worker behavior, and security regression tests.

## Configuration

See [deployment notes](deploy/README.md) for API environment variables, Firebase Admin credentials, trusted proxy configuration, CORS, and container deployment.

Never commit service-account credentials, signing secrets, or production database credentials. Client Firebase configuration is public by design, but API keys must be restricted in the Firebase/Google Cloud console.

## Vercel and Neon migration status

Vercel is currently configured for the static Vite frontend. It does not run the Express API or the FFmpeg worker. The API must be deployed separately and configured through `VITE_API_BASE_URL`.

Neon migrations 001-003 and PostgreSQL adapters for history, preferences, profiles, download history, and activity are present. Browser user-data operations now go through authenticated API routes; direct client Firestore access is denied by rules. The default remains Firestore until `DOWNLYX_DATA_STORE=postgres` is set after the resumable migration is verified. Durable media-job execution and private object-storage integration are still outstanding. Follow [the Neon migration plan](deploy/neon/README.md); do not switch production storage before the migration is verified.

## Production readiness

The current media worker and download state are process/local-storage based. Do not treat the service as horizontally scalable or fully production-ready for arbitrary external URLs until durable job storage, a queue, private object storage, worker network egress isolation, and authenticated deployment smoke tests are implemented.

DOWNLYX is intended for content the user owns or is authorized to access. Respect platform terms and applicable copyright law.
