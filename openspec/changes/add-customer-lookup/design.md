## Context

`erp-sync` (S1-05) keeps `customers` and `receivables` in PostgreSQL. `customers` has the ERP code as key, company name, CNPJ (the ERP's text, unformatted by us), city, state, segment, credit limit in cents, `seller_code` and status. `receivables` has the ERP number as key, `customer_code` with no foreign key, `amount_cents`, `due_on` and `paid_on` (`@db.Date`) and an ERP status that `docs/erp-api-contract.md` and `analysis/reports/receivables-profile.md` show can be stale. `users.seller_code` (nullable) holds the ERP seller text of a seller account; the session middleware puts only `{ id, email, role }` in `response.locals.authenticatedUser`. The base has about 120 customers and no index on `customers.seller_code` or `receivables.customer_code`. See `proposal.md` for the motivation and `specs/customer-lookup/spec.md` for the behavior.

## Goals / Non-Goals

**Goals:**

- One new module, `src/modules/customers/`, with router, service, repository, schemas and OpenAPI, that reads only the local database.
- The credit and new-order rules in pure functions that F05 and F06 can reuse.
- A shared date helper that S1-16 can reuse.

**Non-Goals:**

- No migration, index, extension, dependency or environment variable.
- No change to `auth`, `erp-sync`, `AuthRepository` or the type of `response.locals.authenticatedUser`.
- No ERP call, no order total comparison (RN-03), no former-seller visibility (ADR-0004; deferred to a Sprint 2 task by Antonio on 2026-11-29).

## Decisions

**D3 and D5. `asOf` and the date helper.** `asOf` is today's date in `America/Recife` as `YYYY-MM-DD`. `src/shared/time/business-date.ts` exports `todayInRecife(now)`, `daysBetween(from, to)` and `databaseDateToIsoDay(value)`. Day counts use UTC-midnight dates built from the `YYYY-MM-DD` parts, so they never depend on the server's zone or on daylight saving. `databaseDateToIsoDay` turns a `@db.Date` value (UTC midnight) into `YYYY-MM-DD` with UTC parts, never local time, so a server running in `America/Recife` still shows the stored calendar day (a local-time conversion would show the previous day). If `develop` already has the file when execution starts, it is reused; a different signature stops the work.

**D7. Overdue and open from dates.** Only receivables with `paid_on IS NULL` count. `due_on < asOf` is overdue and `due_on >= asOf` is open, so a title due today is open. `daysOverdue = daysBetween(due_on, asOf)`, so at least 1. The stored receivable `status` is never read. Rejected: trusting the ERP status, because the profile report shows it contradicts `paid_on` in many rows.

**D8. `allowed` and reasons.** `reasons` lists every applicable code in the fixed order `OVERDUE_RECEIVABLES`, `CUSTOMER_BLOCKED`, `CUSTOMER_INACTIVE`, and `allowed` is true exactly when it is empty. `availableCents` does not enter `allowed`: comparing an order total with the available credit is RN-03 and belongs to F06, and the task lists no reason code for it. The credit calculation and the decision are pure exported functions fed with plain data, so F05 and F06 reuse them instead of re-deriving the rules. Rejected: a reason for negative available credit (no code in the contract; it would block a customer who only owes within a limit that was lowered).

**D9. Portfolio.** The repository reads `users.seller_code` by the session user id on every request. The seller sees customers whose `seller_code` equals it exactly (same case, no trimming). A null code gives an empty search and 403 on the record, even for a code that does not exist, so a seller without a portfolio learns nothing. MANAGER and FINANCE have no filter and ADMIN is rejected by the role guard. The portfolio condition is in the repository query of both routes, not a post-filter in the service. Rejected: carrying `sellerCode` in the session (it would change `auth`, and a reassignment would apply only after a new sign-in); reading the code once and caching it (the requirement is "next request").

**D10. 403 versus 404.** For a SELLER with a portfolio, a missing code is 404 and an existing customer of another seller is 403. The task requires 403 for the foreign customer, so a seller can tell an existing code from a missing one. This is accepted: the code is a short ERP key, the 403 body carries no customer data, and hiding it with 404 would contradict the task. Antonio (`AntonioNetoG`), the project manager, confirmed 403 for a foreign customer and 404 for a missing code on 2026-11-29. The service reads the customer first; receivables are read only after the customer is in scope, so no title of an out-of-scope customer is ever read.

**D11. Ordering and caps.** Search: company name ignoring accents and case, then `erp_code`, at most 20. Overdue receivables: `due_on` ascending, then number. The search text is trimmed first, then must have 2 to 100 characters. The path `code` has 1 to 64 characters and is matched exactly. Express 5 does not allow assigning `request.query`, so `validate({ query })` is not used: the handler parses `request.query` and `request.params` with the Zod schemas, as the `erp-sync` router does, and a test through a real route proves it. A repeated `search` arrives as an array and fails the schema with 400.

**D12. Server-side contract failures.** Only the query and the path are client input, so only they may answer 400. The answer and the session are produced by the server: when either does not satisfy its schema, the route throws a plain `Error` with a fixed message and no `cause`, and `problemHandler` logs it and answers the generic 500. The answer goes through `sendValidated(response, schema, body)` in `src/shared/http/send-validated.ts` (`safeParse`, then `response.json` with the parsed data, which still drops undeclared keys); S1-16 reuses the same helper. The session is read with `customerSessionSchema.safeParse` in the router. A broken session after `authenticate` and `requireRole` is a server fault, not a missing session, so it is 500 and logged rather than 401. Rejected: `.parse` (a `ZodError` becomes a 400 "Validation Error" that names internal fields and is not logged) and keeping the `ZodError` as `cause` (the logger serializes the cause chain, and a Zod issue can carry the offending value).

**Search technique (D4).** Chosen: (a) the repository reads the customers in scope with the portfolio condition in the SQL `WHERE` (a Prisma `findMany` with a `select` of the nine listed columns and an equality on `seller_code` for a SELLER); the service then normalizes and matches in code and orders and caps the result. Normalization is `normalize("NFD")`, removal of the combining marks `̀-ͯ`, then lower-casing; the same function is applied to the stored and the typed text. The CNPJ is compared on digits only, and only when the trimmed typed text consists solely of digits, `.`, `/`, `-` and spaces with at least one digit. This rule exists because codes look like `C0001` and almost every head-office CNPJ contains `0001`: comparing the digits of `C0001` with the CNPJs would match nearly every customer and, with the cap of 20, push the right one out of the list. Because matching is plain string `includes`, `%` and `_` are ordinary text and no SQL is built from the input.
Alternative (b): SQL that lower-cases and `translate`s accents with escaped `LIKE` patterns. Rejected: it needs hand-written escaping of `%`, `_` and `\` and a hand-kept accent table, it moves the rules out of unit-testable code into a raw query, and the data is small. Also rejected: the `unaccent` and `pg_trgm` extensions (no new extension is allowed here, and Supabase and the test container would both need it) and a stored normalized column (a migration).
Cost: the read is at most the customer base, about 120 rows of nine short columns, well under the 2 s of US-004 (T21 measures it; the PR carries the `EXPLAIN ANALYZE`). If the base grows to tens of thousands, the read-and-filter approach must move into the database: an index on `seller_code`, a stored normalized search column or `pg_trgm`, and pagination. That would be a new change with a migration.

**Consistency of the record.** The customer and its receivables are read in separate queries. A sync running between the two reads could mix old and new data in one response. Accepted and not wrapped in a `$transaction`: under the default Read Committed isolation a transaction would not give a snapshot anyway, the sync commits page by page so the mixed state is a state the database really had a moment earlier, and the next request is consistent. Rejected: a Repeatable Read transaction (extra complexity and a longer connection for a read of a few rows).

**`overdueReceivables` has no cap.** The ERP lists only titles issued since 2026-10-01 and the paid ones are excluded, so a customer has few. A cap would also make `overdueCents` disagree with the list.

**Problem Details `instance`.** `problemHandler` sets `instance` to `request.originalUrl`, so an error body echoes the search text back to the same caller. This is not a log (the log serializer strips the query string) and the caller already knows it. Accepted. Error bodies use fixed generic detail text and carry no customer data.

**Logging.** The module logs nothing. Internal errors reach the shared handler, which logs the error message; a database error message can carry the values of the query (a company name, a CNPJ). T13 showed this with a database double whose error message contains both: the log held them. So the repository catches every database failure and rethrows one generic error with no message of the original and no `cause` (the logger serializes the cause chain). Trade-off: the operator no longer sees the database message for these reads in the portal's log, only that a customer read failed, and must use the database's own logs to diagnose. Rejected: keeping the original as `cause` (leaks through serialization) and redacting inside the shared handler (a cross-cutting change outside this task).

**Module layout.** `customers.router.ts` (HTTP only, parses the query and the path with Zod, sends every answer through `sendValidated` (D12), takes the user from `response.locals.authenticatedUser`, guards with `requireRole("SELLER", "MANAGER", "FINANCE")` from `src/shared/http/require-role.ts`), `customers.service.ts` (`createCustomersService(repository, now)`: scope, matching, credit rules), `customers.repository.ts` (`createCustomersRepository(database)`: Prisma reads only; excluded from unit coverage and proved by integration tests), `customers.schemas.ts`, `customers.openapi.ts`. Wiring in `src/app/create-app.ts` after `authenticate`; contract in `src/app/create-api-contract.ts`. The module imports nothing from `src/shared/erp/`, from `auth`, from `erp-sync` or from `src/app`.

**ADR.** Decided at close with `/citi-close-change`: ADR-0007 only if the on-read computation of available credit and eligibility is judged cross-cutting; otherwise `Not applicable` with the reason in the change summary.

## Risks / Trade-offs

- A seller sees another seller's customer → the portfolio condition is in the query of both routes with exact equality, read on every request; integration tests by role and for reassignment, plus a service test that no receivable is read out of scope.
- A stale ERP status counts or hides a debt → the status is never read; the test uses a paid-date title with an overdue status and an unpaid title with a paid status.
- Wrong overdue boundary or time zone around 21:00 to 24:00 in Recife → `todayInRecife` is tested at the 03:00 UTC boundary; a title due today is open; dates are compared as `YYYY-MM-DD` and UTC-midnight values.
- The seller tells a missing code from a foreign code (403 versus 404) → accepted (D10).
- Finance may later decide that titles before 2026-10-01 also block → D1 and D2 are the current behavior in the spec; the change would be a spec change.
- Search grows with the base → recorded above with what changes.
- Shared files (`create-app.ts`, `create-api-contract.ts`, `openapi.json`) conflict with other tasks → branch from an updated `develop` and regenerate `openapi.json` after any rebase.

## Migration Plan

Additive only: two new routes, no schema change, no new environment variable. Roll back by reverting the commit; no data is written.
