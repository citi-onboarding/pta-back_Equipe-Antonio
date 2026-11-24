## Context

The API already provides Express composition, Zod validation, Problem Details, configured CORS, and PostgreSQL via Prisma. The portal and mobile app use the `Authorization` header. See [proposal.md](proposal.md) for the scope and [the capability spec](specs/user-authentication/spec.md) for the response contract.

## Goals / Non-Goals

**Goals:** Share the session across serverless instances and support both clients through the same contract. Keep the credential helper usable by the seed and authorization usable by independent modules.

**Non-Goals:** Provision accounts or implement the clients' token storage. Public health and documentation routes keep their current access policy.

## Decisions

- Use random opaque bearer tokens backed by PostgreSQL. Store only a digest of each token. Persist the user and idle deadline with the digest so any API instance can validate the token. Use the current account role from the database on protected requests.
- Renew a still-live session after authorization. Condition renewal on the session still being live and never recreate a revoked session during a concurrent request. Revoke by deleting the current session and leave other devices' sessions intact.
- Store salted password hashes using asynchronous Node.js scrypt with constant-time digest comparison. Perform comparable password verification for an unknown email using a dummy hash. Normalize email before lookup and enforce uniqueness in PostgreSQL.
- Compose the auth module through `src/app`. Keep Zod request and response schemas in `auth.schemas.ts`, HTTP adaptation in `auth.router.ts`, policy in `auth.service.ts`, and Prisma persistence in `auth.repository.ts`. Inject repository and time dependencies. Put password handling in `src/shared/security/password.ts` and role checks in `src/shared/http/require-role.ts`, with the guard operating on the authenticated identity provided by the server.
- Generate the bearer security scheme and auth operations from the executable contract and keep authentication failures in the existing Problem Details format. The invalid-credentials detail is the literal product message specified for the clients.
- Record the session strategy in `docs/adr/0001-session-strategy.md`. Self-contained JWTs would require server-side coordination for immediate revocation and idle timeout. Cookie sessions would require a different client contract and cross-origin credential handling.

## Risks / Trade-offs

- A protected request depends on PostgreSQL and accepted requests update session state. Index the unique token digest and use conditional writes to prevent a concurrent renewal from reviving a signed-out or expired session.
- A stolen bearer token can be replayed while its session is live. Use HTTPS, keep credentials and tokens out of logs, and avoid returning sensitive fields from auth responses.
- Expired sessions become unusable immediately. Periodic removal of expired rows can be scheduled separately.

## Migration Plan

Deploy an additive migration for `users`, `sessions`, and the role enum before deploying auth routes. Validate `SESSION_TTL_HOURS` at startup. On rollback, redeploy the previous API and leave the applied migration intact.
