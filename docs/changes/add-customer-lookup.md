---
change_id: add-customer-lookup
date: 2026-11-29
status: in-progress
owners: [Bruno Rodrigues]
tags: [customers, credit, security, openapi]
related_adrs: [ADR-0007]
openspec_change: openspec/changes/archive/2026-11-29-add-customer-lookup/
---

# Customer search and customer record (S1-18)

## Objective

Let a signed-in seller, manager or finance user find a customer and open its record with the available credit and the answer to "may this customer get a new order", from the portal's stored copy of the ERP data. This is the server side of PRD US-004 (feature F04); the screens are S1-19, and the order features F05 and F06 reuse the credit and eligibility rules.

## Change made

- **Module `src/modules/customers/`:**
  - `customers.router.ts` serves `GET /api/v1/customers?search=` and `GET /api/v1/customers/:code` behind the existing role guard for SELLER, MANAGER and FINANCE. It parses the query and the path inside the handler (Express 5 does not let a middleware assign `request.query`) and sends every response through `sendValidated` (`src/shared/http/send-validated.ts`), which checks it against its Zod schema before sending.
  - `customers.service.ts` holds the rules: the caller's scope, the matching and ordering of the search, and two pure exported functions, `calculateCredit` and `decideNewOrder`, that F05 and F06 reuse.
  - `customers.repository.ts` reads the customers, the unpaid receivables and the seller code of the session user, with Prisma only and only the columns the task lists. The portfolio condition is part of the query.
  - `customers.schemas.ts` and `customers.openapi.ts` define the contract; the OpenAPI is generated from the same Zod schemas.
- **Shared helper `src/shared/time/business-date.ts`:** `todayInRecife`, `daysBetween` and `databaseDateToIsoDay`. S1-16 should reuse it instead of writing a second one.
- **Wiring:** `src/app/create-app.ts` mounts the router after the session middleware, and `src/app/create-api-contract.ts` registers the OpenAPI. `openapi.json` was regenerated (additions only).
- **Search technique:** the repository reads the customers in scope and the service matches in code, normalizing text with `normalize("NFD")` and removing combining marks. No Postgres extension, no migration, no index; see `design.md` for the alternative and what changes if the base grows.
- **Database errors:** the repository rethrows every database failure as one generic error without the original message or cause, because the shared error handler logs the message and a database message can carry a company name or a CNPJ.

## Resulting behavior

- **Search.** The text is trimmed and must have 2 to 100 characters, given once; anything else is 400. A customer matches when the text is contained in the company name or in the code, ignoring case and accents. The CNPJ is compared on digits only, and only when the text is made of digits and `.`, `/`, `-` and spaces; a text such as `C0001` never matches through a CNPJ. `%` and `_` are plain text. At most 20 results, ordered by name and then code, each with `code`, `companyName`, `cnpj`, `city`, `state`, `seller` and `status`.
- **Record.** `GET /api/v1/customers/:code` returns the customer fields, `creditLimitCents`, `openCents`, `overdueCents`, `availableCents` (limit minus open minus overdue, possibly negative), the overdue receivables with `number`, `amountCents`, `dueOn` and `daysOverdue`, `newOrder` and `asOf`. Only receivables without a paid date count; the stored ERP status is ignored. A receivable due today is open.
- **New order.** `newOrder.reasons` lists every applicable reason in the order `OVERDUE_RECEIVABLES`, `CUSTOMER_BLOCKED`, `CUSTOMER_INACTIVE`, and `allowed` is true only when the list is empty. Available credit does not change `allowed`, and an overdue receivable does not change the stored `status`.
- **Portfolio.** A seller finds and opens only customers whose `seller_code` equals the seller's own, read on every request. A customer of another seller is absent from the search and is 403 on the record, without customer data; a missing code is 404. A seller without a seller code gets an empty search and 403 on every record. Manager and finance see every customer. ADMIN gets 403 on both routes.
- **Errors and logs.** No session, an invalid token or an expired session is 401. A database failure is 500 with a generic detail. An answer or a session that breaks its schema is a server failure: 500 with the generic detail, logged once with a fixed message and without the data, never a 400. The module writes no search text, CNPJ or company name to the log.
- **Stored data only.** The ERP is never called.

## Impact

- **API:** two new read-only routes, additive. No existing path or schema changed. S1-19 consumes the response shapes, so changing field names or formats after merge breaks the web.
- **Database:** none. No migration, no schema change, no index, no extension. The generated Prisma client is unchanged.
- **Security and privacy:** the routes expose company names, CNPJs (which can belong to a person), limits and receivables. Access is decided on the server on every request. The risk level is high; the decisions are recorded in ADR-0007.
- **Other modules:** `auth`, `erp-sync` and `AuthRepository` are untouched. `src/app/create-app.ts`, `src/app/create-api-contract.ts` and `openapi.json` are shared files, so a rebase on a branch that also changes them needs `pnpm openapi:generate` again.
- **Dependencies and environment:** none added.
- **Deferred:** a former seller does not keep seeing the period in which they served a customer, which the client decided at the kickoff of 2026-11-25 (ADR-0004). Antonio (`AntonioNetoG`), the project manager, accepted deferring it on 2026-11-29; it becomes a Sprint 2 task.

## Validations executed

Node.js 22.23.2, `VITEST_MAX_WORKERS=2`, on 2026-11-29, after merging `origin/develop` at `a5bd655` and the review fixes.

| Command                                                                     | Result                                                                                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                                            | `Lockfile is up to date, resolution step is skipped`                                                                                                                               |
| `pnpm db:generate`                                                          | `Generated Prisma Client (7.10.1)`, no diff                                                                                                                                        |
| `pnpm format:check`                                                         | `All matched files use Prettier code style!`                                                                                                                                       |
| `pnpm verify`                                                               | exit 0: typecheck, lint, `Test Files 26 passed (26)`, `Tests 394 passed (394)`, architecture `3 passed (3)`, `spec:validate` `7 passed, 0 failed`, `openapi:check`, `skills:check` |
| `pnpm test:coverage`                                                        | exit 0: statements 96.02%, branches 94.17%, functions 94.85%, lines 97.14% (thresholds 90/85); every new file at 100% (the repository is excluded by `vitest.config.ts`)           |
| `pnpm test:integration`                                                     | exit 0: `Test Files 9 passed (9)`, `Tests 182 passed (182)`, of which 55 in `customers-access.integration.test.ts` and 15 in `customers.repository.integration.test.ts`            |
| `pnpm build`                                                                | exit 0                                                                                                                                                                             |
| `pnpm openapi:check`                                                        | passes; the review fixes do not change the contract                                                                                                                                |
| `pnpm exec openspec validate add-customer-lookup --strict --no-interactive` | `Change 'add-customer-lookup' is valid`                                                                                                                                            |
| `pnpm test:container`                                                       | Not applicable: no Dockerfile, migration, health check or delivery change                                                                                                          |

Timing, 20 runs over a local PostgreSQL 17 container with 150 customers and 600 receivables (the PRD limit is 2000 ms; hosted-network latency is not included): search median 6.9 ms, p95 9.2 ms, max 9.8 ms; record median 6.9 ms, p95 9.4 ms, max 12.5 ms. `EXPLAIN (ANALYZE, BUFFERS)` of the SQL equivalent to the four repository reads, after `ANALYZE`, shows a sequential scan in each, with execution times from 0.009 ms to 0.056 ms; the SQL was written by hand, not captured from Prisma.

The Red, Green and Refactor commands and results of each slice are in `openspec/changes/archive/2026-11-29-add-customer-lookup/tasks.md`.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-11-29-add-customer-lookup/proposal.md`
- Specification: `openspec/changes/archive/2026-11-29-add-customer-lookup/specs/customer-lookup/spec.md`
- Design: `openspec/changes/archive/2026-11-29-add-customer-lookup/design.md`
- Tasks: `openspec/changes/archive/2026-11-29-add-customer-lookup/tasks.md`
- Consolidated specification: `openspec/specs/customer-lookup/spec.md`
- ADR: [ADR-0007](../adr/0007-seller-portfolio-and-credit-figures-on-read.md) (accepted). Evaluated against `docs/adr/README.md`: the security invariant trigger fires, because the change sets the seller visibility rule that ADR-0004 left open and that F05 and F09 will reuse, and the credit figures that F05 and F06 reuse.
- Related: ADR-0003 (ERP boundaries), ADR-0004 (seller assignment history)

## Usage

With a session token from `POST /api/v1/auth/login`:

- `GET /api/v1/customers?search=maracatu` with `Authorization: Bearer <token>` lists up to 20 matching customers.
- `GET /api/v1/customers/<code>` with the same header returns the record. Errors are `application/problem+json`.

The contract is in `openapi.json` and at `/docs`.

## Implementation notes

- **Search cost.** The search reads every customer in scope and filters in memory. That is fine for about 120 customers. For a base in the tens of thousands, move it into the database (an index on `seller_code`, a stored normalized column or `pg_trgm`, and pagination) in a new change with a migration.
- **Defaults pending Finance.** The figures use only the receivables the ERP lists (issued since 2026-10-01), and an overdue receivable does not change the customer's status. A decision by Finance on older receivables is a specification change.
- **403 versus 404.** A seller can tell an existing foreign code (403) from a missing one (404). Accepted because the task requires 403 there, and confirmed by Antonio on 2026-11-29.
- **Problem Details echo.** The shared handler sets `instance` to the request URL, so an error body repeats the search text to the same caller. It is not a log and the caller already knows it.
- **Role fallback.** The service treats any role other than SELLER as seeing every customer. ADMIN is stopped by the route guard, which the integration tests cover; the service itself does not fail closed for an unknown role.
- **Response parsing.** The shared error handler maps any Zod error to 400. The router therefore never lets a `ZodError` escape for server-made data: the answer goes through `sendValidated` and the session through `safeParse`, and a mismatch throws a plain error with a fixed message and no cause, which the handler logs and answers with 500 (design D12). The query and the path still answer 400. S1-16 reuses `sendValidated`.
- **Consistency.** The customer and its receivables are read in separate queries, so a synchronization between the two reads could mix old and new data in one response; the next request is consistent.
- **Operator diagnostics.** The log of the portal no longer carries the database message of a failed customer read; use the database's own logs.
