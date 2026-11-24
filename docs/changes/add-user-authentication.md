---
change_id: add-user-authentication
date: 2026-11-24
status: in-progress
owners: []
tags: [authentication, sessions]
related_adrs: [ADR-0001]
openspec_change: openspec/changes/add-user-authentication/
---

# S1-01 user authentication

## Objective

Give the DistriLux portal and mobile app a shared server-side sign-in contract
with idle expiry, sign-out, and access checks based on the current user role.

## Change made

Added an additive migration for users, roles, and sessions. The authentication
module uses injected persistence and time dependencies. The shared password
helper uses salted scrypt, and the shared Express role guard checks the identity
provided by server-side authentication. The application generates the OpenAPI
contract from its Zod schemas.

## Resulting behavior

- Structured request logs include the URL path and omit the query string.
- Valid credentials return `200` with the bearer token and public user fields.
- Invalid request bodies return `400`. An unknown email and an incorrect
  password return the same `401` Problem Details response.
- `GET /api/v1/auth/me` returns the current identity and renews a live session.
  Missing, invalid, and expired tokens receive `401`.
- `POST /api/v1/auth/logout` returns `204` and revokes the presented token.
  Other sessions remain active, and concurrent renewal cannot restore the
  revoked session.
- The shared role guard returns `403` when the current role is outside the
  route's allowlist.

## Impact

The change adds three operations to the API contract. The portal and mobile app
use the same bearer header. Apply the migration before deploying the new API.
For rollback, redeploy the previous API and retain the applied migration.
Passwords and session tokens are persisted as hashes or digests.

## Validations executed

Verification used Node.js 22 and pnpm 12.5.1, with `origin/develop` as the
integration baseline.

| Command                          | Result                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`              | All matched files use Prettier code style.                                                             |
| `pnpm verify`                    | Typecheck and lint exited 0. Vitest ran 60 tests across 12 files, and all 3 architecture tests passed. |
| `pnpm spec:validate` (in verify) | `Totals: 2 passed, 0 failed (2 items)`.                                                                |
| `pnpm openapi:check` (in verify) | Exited 0. The generated file matches the application contract.                                         |
| `pnpm build`                     | Typecheck and `tsc -p tsconfig.build.json` exited 0.                                                   |
| `pnpm test:coverage`             | 60 tests passed. Statements 98.46%, branches 96.66%, functions 100%, lines 100%.                       |
| `pnpm test:integration`          | `Tests 15 passed (15)`, including both expiry boundaries and concurrent logout and renewal.            |
| `pnpm test:container`            | The authentication migration was applied. `Production container smoke test passed.`                    |

## Related artifacts

- [Proposal](../../openspec/changes/add-user-authentication/proposal.md)
- [User authentication specification](../../openspec/changes/add-user-authentication/specs/user-authentication/spec.md)
- [Design](../../openspec/changes/add-user-authentication/design.md)
- [Tasks](../../openspec/changes/add-user-authentication/tasks.md)
- [ADR-0001](../adr/0001-session-strategy.md)

## Usage

Send `email` and `password` to `POST /api/v1/auth/login`. Use the returned token
in `Authorization: Bearer <token>` for `/me` and `/logout`. Configure
`SESSION_TTL_HOURS` to change the default eight-hour idle window.

## Implementation notes

Account provisioning and expired-session cleanup are separate work. The
response format was confirmed with Kaio and Alam without changes. Kaio's pull
request review is pending.
