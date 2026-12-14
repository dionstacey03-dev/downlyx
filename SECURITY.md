# Security policy

## Reporting a vulnerability

Please report suspected security vulnerabilities privately through GitHub's
**Security** tab using **Report a vulnerability** (private vulnerability
reporting), if available. Do not publish exploit details or personal data in
a public issue.

Include the affected component, impact, reproduction steps, and any relevant
logs with secrets removed.

## Client configuration and identity

The Firebase web API key is client-side configuration and is visible in the
browser bundle. It is not an authorization credential by itself. Restrict it
in Google Cloud to the Firebase APIs this application requires, configure
Firebase authorized domains, and never allowlist unrelated billable APIs on
a publicly exposed Firebase key.

Firebase Authentication remains the identity provider. The API must derive
the owner UID from a verified Firebase ID token; never trust a client-supplied
owner ID.

## User data access

Browser profile, download-history, and activity operations go through the
authenticated Express API. Direct client access to Firestore user-data
collections is denied by `firestore.rules`. The API applies ownership checks,
input validation, and rate limits.

Firebase Admin SDK operations bypass Firestore rules. Keep Admin credentials
server-side and preserve the API's verified-UID checks. The Firestore rules
are not a substitute for server authorization.

## Database and object-storage secrets

Neon `DATABASE_URL`, S3 access-key IDs, S3 secret access keys, Firebase
service-account private keys, OAuth client secrets, and signing keys are
server-only secrets. Never put them in a `VITE_*` variable, frontend bundle,
repository, issue, or log.

Use a least-privilege Neon runtime role, separate from the migration/owner
role. Keep the DOWNLYX media bucket private; serve files only through
authenticated, short-lived download authorization.

## Secret remediation

If a real secret is committed:

1. Revoke or rotate it with its provider immediately.
2. Update the deployment to use the replacement.
3. Remove the exposed value from the current source.
4. Review and clean Git history where appropriate.
5. Confirm the provider's audit/activity logs for unexpected use.
