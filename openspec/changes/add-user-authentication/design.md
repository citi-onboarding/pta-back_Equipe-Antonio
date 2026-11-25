## Context

The API uses Express, Zod, Problem Details, CORS, and PostgreSQL via Prisma. Vercel can send requests from the same client to different serverless instances. See [proposal.md](proposal.md) for the scope and [the capability spec](specs/user-authentication/spec.md) for the response contract.

## Goals / Non-Goals

**Goals:** Share session and throttling state across serverless instances. Make server-side authorization available to independent modules through a shared role guard.

**Non-Goals:** Provision accounts, implement client token storage, add an absolute session lifetime, or schedule cleanup of expired sessions. Replacing the general request limit is a separate change.

## Decisions

- **Opaque bearer sessions in PostgreSQL.** Store the token digest, user reference, and idle deadline so any instance can validate and revoke a session. Sign-out deletes only the presented session. Self-contained JWTs would still need server-side state for immediate revocation and idle expiry. Cookies would change the client contract and cross-origin credential handling. Record the session strategy in ADR-0001.
- **Two-hour default idle window.** Keep `SESSION_TTL_HOURS` configurable. The former eight-hour default allowed an unused token to remain valid longer than needed for daily use.
- **Authentication composed in `src/app`.** Mount the login router before `createAuthenticate(service)` on `/api/v1` and mount protected routes after the middleware. It makes the current user available through `response.locals.authenticatedUser`. Independent modules use `src/shared/http/require-role.ts` and stay isolated from the auth module. Opt-in authentication would leave new routes exposed when registration omits the guard.
- **Renewal at authentication time.** Fetch the current user and renew the live session in one repository call, including for requests later denied by role. Condition the write on the session still being live so concurrent requests cannot revive a revoked or expired session. Renewal after the role check would require a second repository call.
- **Password verification with scrypt.** Keep asynchronous salted hashing, constant-time digest comparison, dummy verification for unknown emails, and database-enforced normalized email uniqueness. Skipping verification when an email is unknown would create a timing difference.
- **Sign-in throttling in PostgreSQL.** Store one row per `email:<sha256(normalized email)>` or `address:<sha256(client address)>`. Reserve both attempts in a transaction using atomic `INSERT … ON CONFLICT … DO UPDATE … RETURNING` operations before verifying credentials. An attempt above either limit exits before password verification. Password verification and the recording of a successful sign-in happen outside that transaction, so the counter row lock is not held during scrypt; a successful sign-in clears the counts and creates the session in a second short transaction that processes the keys in the same order, email first, then address. Holding one transaction across scrypt would serialize every sign-in from one address behind the previous verification, and about twenty concurrent sign-ins from one store network would exceed the interactive transaction timeout. A successful sign-in clears the email count and decrements the address count. When that leaves no counted attempts, discard the address window so the next counted attempt starts a full fifteen-minute window. Later sign-in attempts purge expired windows. An in-memory counter would be isolated to one serverless instance, Redis or Upstash would add a service, and a combined email-and-address key would fail to limit attempts distributed across addresses. Record this strategy in ADR-0002.
- **Literal throttling message.** Use the product detail in the existing Problem Details format and derive OpenAPI from the executable Zod schemas. A generic or dynamic detail would require clients to supply their own message. The warning records only the limit category alongside normal request metadata.
- **Trusted proxy hops.** Map `TRUST_PROXY_HOPS` to Express `trust proxy`. It defaults to zero in development and test. In production, startup fails when it is absent or empty, so the deployment must declare it: zero for direct connections, such as a local container, and one for the direct Vercel deployment, where Vercel supplies `X-Forwarded-For`. The container image does not set it. A silent production default of zero would make every Vercel request share the proxy address and its counter, so twenty failures by anyone would block sign-in for everyone. Trusting forwarding headers unconditionally would allow a direct client to supply its own address. [Vercel request headers](https://vercel.com/docs/headers/request-headers#x-forwarded-for)
- **Separate additive migration.** Add `login_attempts` in a new migration. Changing the existing auth migration would break migration history for databases that already applied it.

## Risks / Trade-offs

- Deliberate lockout of another account → Rejected attempts keep the original window. The lock expires fifteen minutes after that window started.
- IPv4 digests can be reversed by enumerating addresses → Purge expired rows on later sign-in attempts and keep addresses and digests out of logs. Record HMAC as a possible future change.
- Session renewals and sign-in counters add database writes → Index the token digest, attempt keys, and window start time. The expected DistriLux traffic supports one renewal write per authenticated request and two counter updates per sign-in attempt.
- Users behind the same NAT share a counter → Successful sign-ins do not consume the address allowance. The address limit is twenty attempts, compared with five for each email.
- The general in-memory limit is instance-local on Vercel → Track changes to the general limit separately.
- A stolen bearer token can be replayed while the session is live → Use HTTPS, keep credentials and tokens out of logs, and restrict auth responses to their public schema.

## Migration Plan

Apply both additive migrations before deploying the API. Set `TRUST_PROXY_HOPS=1` on Vercel before deploying, because a production start without it fails, and use the two-hour `SESSION_TTL_HOURS` default unless the deployment requires an override. On rollback, redeploy the previous API and retain the tables and migration history.
