## Context

`history-load` is the existing ADMIN-only read capability: a reader interface in the router, `requireRole("ADMIN")`, `sendValidated`, a Prisma repository and OpenAPI registration. `authenticate` already guards every `/api/v1` route and reads the stored role on each request. See proposal.md for motivation.

## Goals / Non-Goals

**Goals:** one ADMIN-only read route whose response cannot carry credentials.

**Non-Goals:** user management, pagination, filters, schema changes.

## Decisions

- New module `src/modules/users` (router, schemas, repository, openapi), no service: there is no business logic. Alternative rejected: `pnpm gen:module` output as is, which scaffolds a service; adding the route to `auth`, which is about sessions rather than the account directory.
- The repository selects only `id`, `email`, `role`, `sellerCode`, and the response schema strips unknown keys: two independent barriers against leaking hashes.
- Sort by e-mail in code point order in JavaScript, so the order does not depend on the database collation (as `orders-delivery.repository.ts` does). Alternative rejected: `ORDER BY` in SQL.
- The response `email` is a non-empty string, not an e-mail format: this is the administrator's audit view, and one odd stored value must be shown rather than turn the list into a 500. `id` stays a UUID because Prisma generates it.
- No ADR: a local, reversible read route.

## Risks / Trade-offs

- [Unbounded list] → the team is small; the global rate limiter applies; pagination is out of scope.
- [Ordering lives in the repository, which unit coverage excludes] → an integration test inserts accounts out of order.
- [Web deployed before the API] → the screen shows its error state; deploy the API first or together.
