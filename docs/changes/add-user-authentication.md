---
change_id: add-user-authentication
date: 2026-11-25
status: shipped
owners: []
tags: [authentication, sessions, security]
related_adrs: [ADR-0001, ADR-0002]
openspec_change: openspec/changes/archive/2026-11-30-add-user-authentication/
---

# S1-01 user authentication

## Objective

Give the DistriLux portal and mobile app a shared server-side sign-in contract
with idle expiry, sign-out, protection of API routes by default, sign-in
throttling, and access checks based on the current user role.

## Change made

Two additive migrations create the role enum, `users`, and `sessions`, and then
`login_attempts`. The authentication module uses injected persistence and time
dependencies. The shared password helper uses salted scrypt. `src/app` mounts
the sign-in router and then the authentication middleware on `/api/v1`, so
routes registered later require a live session. The middleware fetches the
current user and renews the session in one conditional write and exposes the
user through `response.locals.authenticatedUser`. Other modules restrict roles
with the shared `require-role` guard.

Sign-in reserves an email counter and an address counter in one short
transaction before verifying the password. Password verification runs with no
transaction open, and a successful sign-in is recorded in a second short
transaction, so simultaneous sign-ins from one address do not queue behind each
other's scrypt. Both keys are SHA-256 digests. `TRUST_PROXY_HOPS`
maps to Express `trust proxy`, so the address comes from forwarding headers only
behind a configured proxy. The application generates the OpenAPI contract from
its Zod schemas. Pull request CI now enforces coverage across `src/shared` and
`src/modules` and runs the PostgreSQL integration suite in a path-filtered
workflow.

## Resulting behavior

- Valid credentials return `200` with the bearer token and public user fields.
- Invalid request bodies return `400`. An unknown email and an incorrect
  password return the same `401` Problem Details response.
- The sixth counted attempt for one email, or the twenty-first from one client
  address, within fifteen minutes returns `429` with
  `Muitas tentativas. Tente novamente em alguns minutos.` and `Retry-After`,
  even with correct credentials. Registered and unknown emails are throttled
  identically, and email case does not bypass the limit.
- A successful sign-in clears its email count and does not count against its
  client address.
- Every `/api/v1` request except sign-in requires a live session. Missing,
  invalid, and expired tokens, sessions of deleted users, and unknown paths
  without a session receive `401`.
- Operational routes and allowed cross-origin preflight remain public.
- Each authenticated request renews the idle deadline, which defaults to two
  hours. Requests later denied by role also renew it.
- `GET /api/v1/auth/me` returns the current identity.
- `POST /api/v1/auth/logout` returns `204` and revokes only the presented
  session. Concurrent renewal cannot restore it.
- The role guard returns `403` when the current database role is outside the
  route's allowlist. Role changes take effect without signing in again.
- Structured request logs include the URL path and omit the query string.
  Throttling warnings name only the limit that applied.

## Impact

- **API** — Three authentication operations and bearer security are added to
  the contract. Every other `/api/v1` route now requires a session, and sign-in
  can return `429`.
- **Clients** — The portal and mobile app send `Authorization: Bearer <token>`
  and must handle `401` by returning to sign-in and `429` by showing the
  provided message.
- **Database** — Apply both additive migrations before deploying the API. For
  rollback, redeploy the previous API and retain the tables and migration
  history.
- **Configuration** — `SESSION_TTL_HOURS` defaults to `2`. Set
  `TRUST_PROXY_HOPS=1` on Vercel. Production startup fails when
  `TRUST_PROXY_HOPS` is absent or empty, so a deployment cannot silently share
  one address counter. Development and test default to `0`.
- **CI** — Pull requests run `pnpm test:coverage`. `integration.yml` runs
  `pnpm test:integration` when source, Prisma, dependency, or integration
  configuration files change.
- **Security and privacy** — Passwords, session tokens, emails, and client
  addresses are stored only as hashes or digests.

## Validations executed

Verification used Node.js 22.23.5 and pnpm 12.5.1 on 2026-11-25.

| Command                          | Result                                                                                                                                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm format:check`              | `All matched files use Prettier code style!`                                                                                                                                                                                                        |
| `pnpm verify`                    | Run in a clean worktree of the branch, because ESLint also reads an untracked local `analysis/.venv/`. Typecheck and lint exited 0. Vitest ran `Tests 97 passed (97)` across 15 files, and all 3 architecture tests passed. Skill discovery passed. |
| `pnpm spec:validate` (in verify) | `Totals: 2 passed, 0 failed (2 items)`.                                                                                                                                                                                                             |
| `pnpm openapi:check` (in verify) | Exited 0. The generated file matches the application contract.                                                                                                                                                                                      |
| `pnpm build`                     | Typecheck and `tsc -p tsconfig.build.json` exited 0.                                                                                                                                                                                                |
| `pnpm test:coverage`             | `Tests 97 passed (97)`. Statements 95.94%, branches 90.62%, functions 94.59%, lines 96.45%, against 90% thresholds.                                                                                                                                 |
| `pnpm test:integration`          | `Test Files 2 passed (2)`, `Tests 27 passed (27)` against disposable PostgreSQL, including twenty simultaneous sign-ins from one address.                                                                                                           |
| `pnpm test:container`            | Both migrations were applied to the smoke database with `TRUST_PROXY_HOPS=0`. `Production container smoke test passed.` Without the variable, the image refused to start.                                                                           |

After the archive on 2026-11-30, confirmed by Antonio: `openspec validate --specs --strict`
reported `Totals: 6 passed, 0 failed (6 items)`.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-11-30-add-user-authentication/proposal.md)
- [User authentication specification](../../openspec/changes/archive/2026-11-30-add-user-authentication/specs/user-authentication/spec.md)
- [Backend foundation specification delta](../../openspec/changes/archive/2026-11-30-add-user-authentication/specs/backend-foundation/spec.md)
- [Design](../../openspec/changes/archive/2026-11-30-add-user-authentication/design.md)
- [Tasks](../../openspec/changes/archive/2026-11-30-add-user-authentication/tasks.md)
- Consolidated specifications: [user-authentication](../../openspec/specs/user-authentication/spec.md)
  and [backend-foundation](../../openspec/specs/backend-foundation/spec.md)
- [ADR-0001: Session strategy](../adr/0001-session-strategy.md)
- [ADR-0002: Sign-in throttling strategy](../adr/0002-sign-in-throttling-strategy.md)

## Usage

Send `email` and `password` to `POST /api/v1/auth/login`. Send the returned
token in `Authorization: Bearer <token>` on every other `/api/v1` request. Call
`POST /api/v1/auth/logout` to end the session. Set `SESSION_TTL_HOURS` to change
the two-hour idle window and `TRUST_PROXY_HOPS` to the number of proxies in
front of the API. Protect a route by role with `requireRole` from
`src/shared/http/require-role.ts`.

## Implementation notes

The ADR evaluation produced two records. ADR-0001 covers opaque PostgreSQL
sessions, the two-hour idle window, and protection by default, because they set
a durable security invariant and client contract. ADR-0002 covers PostgreSQL
throttling and trusted proxy hops, because they set a security invariant and
chose between real infrastructure alternatives.

Account provisioning, password resets, absolute session expiry, cleanup of
expired sessions, and replacement of the instance-local general request limit
are separate work. The response format was confirmed with Kaio and Alam without
changes. Kaio reviewed the first version of the pull request, and this version
addresses that review.
