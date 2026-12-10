---
change_id: add-user-list
date: 2026-12-09
status: in-progress
owners: [Bruno Rodrigues]
tags: [user-directory, authorization, personal-data]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-09-add-user-list/
---

# S3-20 · Administrator user list

## Objective

Let the administrator (IT) see who can enter the portal, with which role and seller code, without database access.

## Change made

New `users` module with one read route, `GET /api/v1/users`, mounted after session authentication and restricted to ADMIN. Only `id`, `email`, `role` and `sellerCode` are selected, and the response schema strips any other key. Sorting happens in code, in code point order, so it does not depend on the database collation. `openapi.json` was regenerated.

## Resulting behavior

- ADMIN receives `200 { users: [{ id, email, role, sellerCode }] }` with every account, ordered by e-mail; `sellerCode` is `null` when the account has none.
- SELLER, MANAGER and FINANCE receive 403; no session, an unknown token or an expired session receive 401.
- The role stored at request time decides, so an ADMIN demoted during a session receives 403.
- A read or response-contract failure answers a generic 500 with no e-mail.

## Impact

- API: one new route; no existing route changes. The web `/usuarios` screen depends on it, so deploy the API before or together with the web.
- Security: e-mails are personal data. Password hashes and session data never leave the server, and listed accounts are not logged.
- Database, environment variables and scheduled work: none.
- Risk: the list is unbounded on purpose (a small team); the global rate limiter applies.

## Validations executed

Node 22, `VITEST_MAX_WORKERS=2`.

- `pnpm format:check`: "All matched files use Prettier code style!"
- `pnpm verify` (typecheck, lint, tests, architecture, `spec:validate` 26 passed 0 failed, `openapi:check`, `skills:check`): exit 0. A first run failed on two `no-non-null-assertion` lint errors in the integration test, fixed before the passing run.
- `pnpm test:coverage`: 89 test files and 1868 tests passed; all files 92.75% statements, 89.56% branches, 91.91% functions, 93.84% lines.
- `pnpm build`: exit 0.
- `pnpm test:integration`: 40 test files and 1018 tests passed.
- `pnpm exec openspec validate add-user-list --strict`: "Change 'add-user-list' is valid".
- `pnpm test:container`: not applicable, no change to delivery, migrations, health checks or Docker.

## Related artifacts

- [Proposal](../../openspec/changes/archive/2026-12-09-add-user-list/proposal.md)
- [Specification](../../openspec/changes/archive/2026-12-09-add-user-list/specs/user-directory/spec.md)
- [Design](../../openspec/changes/archive/2026-12-09-add-user-list/design.md)
- [Tasks](../../openspec/changes/archive/2026-12-09-add-user-list/tasks.md)
- ADR: not applicable. A local, reversible read route that reuses the existing session and role checks.

## Usage

`GET /api/v1/users` with an ADMIN session as `Authorization: Bearer <token>` or the session cookie. Accounts are still created with `pnpm users:provision`.

## Implementation notes

Creating, editing, deactivating users, password reset, pagination and filters are out of scope.
