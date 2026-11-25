## Why

S1-01 establishes server-side sign-in and authorization for the DistriLux portal and mobile app. It enables the client sign-in flow and the protected features in S1-04, S1-06, S1-07, and S1-09.

## What Changes

- Add sign-in, sign-out, and current-user operations under `/api/v1/auth`.
- Persist users, their assigned roles, password hashes, and revocable sessions. Expire sessions after two hours of inactivity by default. Renew a live session on every authenticated request, including requests later denied by role.
- Require a live session for every request under `/api/v1` except `POST /api/v1/auth/login`. Keep operational routes and allowed cross-origin preflight public.
- Enforce role restrictions on the server and return a uniform response for invalid credentials.
- Throttle sign-in after five counted attempts per email or twenty per client address in a fifteen-minute window. Return `429` with `Retry-After` when either limit applies.
- Configure trusted proxy hops for deployments that supply a forwarded client address.
- Publish the validated HTTP contract and run coverage and integration checks on pull requests.
- Scope excludes user management, account registration, password resets, client implementation, seed data, absolute session expiry, cleanup of expired sessions, and changes to the general request limit.

## Capabilities

### New Capabilities

- `user-authentication`: Establish and revoke user sessions, retrieve the current identity, enforce route access by role, and throttle repeated sign-in attempts.

### Modified Capabilities

- `backend-foundation`: Keep URL query strings out of structured request logs and configure trusted proxy hops.

## Impact

- **API** — Generated OpenAPI describes the three authentication operations and bearer security. Sign-in can return `429` with `Retry-After`. Requests without a live session to any other `/api/v1` path return `401`.
- **Database** — One additive PostgreSQL migration creates `users`, `sessions`, and the user role enum. A second adds `login_attempts`.
- **Security** — Session and role checks protect API routes by default. PostgreSQL-backed limits restrict repeated sign-in attempts across instances.
- **Privacy** — Throttling stores SHA-256 digests of normalized emails and client addresses. Later sign-in attempts remove expired rows.
- **Observability** — Throttling warnings identify which limit applied. Request logs omit credentials, session tokens, and personal data.
- **Operations** — `SESSION_TTL_HOURS` defaults to `2`. Set `TRUST_PROXY_HOPS=1` for Vercel. Pull request CI enforces coverage and runs PostgreSQL integration tests in a workflow filtered by path.
- **Documentation** — Update ADR-0001, add ADR-0002, and record verification in the change summary.
