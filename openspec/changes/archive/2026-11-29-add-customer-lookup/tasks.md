Every slice below runs one Red, Green and Refactor cycle with `/citi-tdd-cycle add-customer-lookup`, with the user's confirmation between phases. Run commands from the repository root with Node.js 22 and `VITEST_MAX_WORKERS=2`. Test ids (T01 to T27) are labels from the author's planning notes, which are not in the repository; each slice below names its test files, and the pull request maps every requirement to them.

## 1. SDD

- [x] 1.1 Read the proposal, the spec scenarios and `design.md`; confirm `develop` still has no `src/shared/time/business-date.ts` and no other reader of `users.seller_code` outside `auth`, the seed and `erp-sync`.
- [x] 1.2 Run `pnpm gen:module customers` (creates only the placeholder schemas, service and test; production files are written in the Green phase of the slice that has their failing test).
- [x] 1.3 Run `openspec validate add-customer-lookup --strict --no-interactive`.

## 2. Red

- [x] 2.1 Slice 1: write `src/shared/time/business-date.test.ts` (T04, T26): day in Recife around 03:00 UTC, whole-day difference across month and leap-year boundaries, database date to `YYYY-MM-DD` under `TZ=America/Recife` and `TZ=UTC`. Run it and record the failure.

Red evidence (slice 1): `vitest run src/shared/time/business-date.test.ts` reported
`19 failed (19)` on Node.js 22, each with `todayInRecife`, `daysBetween` or
`databaseDateToIsoDay is not a function`. An empty `business-date.ts`
(`export {};`) only lets the import resolve.

- [x] 2.2 Slice 2: write `customers.service.test.ts` with a fake repository for the credit and new-order rules (T06, T07), the due-today and due-yesterday boundary (T04), and the scope calls (T19). Run it and record the failure.

Red evidence (slice 2): `vitest run src/modules/customers/customers.service.test.ts`
reported `23 failed (23)` on Node.js 22, each with `calculateCredit`,
`decideNewOrder` or `createCustomersService is not a function`. An empty
`customers.service.ts` (`export {};`) only lets the import resolve; the
placeholder `customers.test.ts` was deleted.

- [x] 2.3 Slice 3: add the matching, ordering and cap tests to the service tests (unit halves of T02, T10, T11 and T25). Record the failure.

Red evidence (slice 3): `vitest run src/modules/customers/customers.service.test.ts`
reported `16 failed | 30 passed (46)` on Node.js 22. The 16 failures are
assertions such as `expected [] to deeply equal [ 'Elétrica São João' ]`, because
`search` still returns an empty list. The 7 new tests that already pass are the
"finds nothing" cases (a non-numeric text never compares the CNPJ, `%`, `_` and
SQL text); they guard against a match that is too wide once matching exists.

- [x] 2.4 Slice 4: write `customers.schemas.test.ts` and `customers.router.test.ts` with a fake service and the real problem handler (T09, T20, ADMIN not reaching the service in T16, no service call on invalid input). Record the failure.

Red evidence (slice 4): `vitest run src/modules/customers/customers.router.test.ts src/modules/customers/customers.schemas.test.ts`
reported `55 failed (55)` on Node.js 22, each with `createCustomersRouter is not a
function` or `Cannot read properties of undefined (reading 'parse' | 'safeParse')`.
Empty `customers.schemas.ts` and `customers.router.ts` (`export {};`) only let the
imports resolve.

- [x] 2.5 Slice 5: write `src/app/customers-access.integration.test.ts` and `customers.repository.integration.test.ts` over PostgreSQL, starting with T01 and then T02, T03, T05, T08, T09, T10, T11, T12, T25, T27, T15, T16, T17, T18, T13 and T14, T21. Record the failure.
  - [x] 2.5a Repository integration test (`customers.repository.integration.test.ts`).
  - [x] 2.5b HTTP integration tests over the real app (`customers-access.integration.test.ts`).

Red evidence (slice 5b): `vitest run --config vitest.integration.config.ts src/app/customers-access.integration.test.ts`
reported `51 failed | 4 passed (55)` on Node.js 22 against a migrated PostgreSQL
container. The failures are `expected 200 "OK", got 404 "Not Found"` and
`expected 404 to be 400 | 403 | 500`, because the customers routes are not mounted
yet. The 4 that pass are the three 401 cases (no token, invalid token, expired
session), which the existing session middleware already answers, and the static
check that the module imports nothing from the ERP client, another module or the
app layer.

Red evidence (slice 5a): `vitest run --config vitest.integration.config.ts src/modules/customers/customers.repository.integration.test.ts`
reported `15 failed (15)` on Node.js 22 against a migrated PostgreSQL container,
each with `createCustomersRepository is not a function`. An empty
`customers.repository.ts` (`export {};`) only lets the import resolve.

- [x] 2.6 Slice 6: write the OpenAPI assertions of T22 (both paths, bearer scheme, parameters, responses 200, 400, 401 and 403, and 404 only on the record). Record the failure.

Red evidence (slice 6): `vitest run src/modules/customers/customers.openapi.test.ts src/app/create-app.test.ts`
reported `7 failed | 34 passed (41)` on Node.js 22. Six module tests fail with
`registerCustomersOpenApi is not a function` (an empty `customers.openapi.ts`
only lets the import resolve) and the app test fails with
`expected undefined to deeply equal [ { bearerAuth: [] } ]`. `pnpm openapi:check`
still passes because the contract does not mention the routes yet.

## 3. Green

- [x] 3.1 Slice 1: add `src/shared/time/business-date.ts` with the minimum code for T04 and T26; rerun its test.

Green evidence (slice 1): `vitest run src/shared/time/business-date.test.ts` reported
`19 passed (19)` on Node.js 22. `tsc --noEmit`, `eslint src/shared/time` and
`prettier --check src/shared/time` report nothing for the new files.

- [x] 3.2 Slice 2: add the pure credit and eligibility functions and the scope handling in `customers.service.ts`; rerun the service tests.

Green evidence (slice 2): `vitest run src/modules/customers/customers.service.test.ts`
reported `23 passed (23)` on Node.js 22. `tsc --noEmit`, `eslint` and
`prettier --check` report nothing for the two files. `search` only resolves the
scope and reads the customers for now; matching, ordering and the cap of 20 are
slice 3.

- [x] 3.3 Slice 3: add the normalization, matching, ordering and cap; rerun the service tests.

Green evidence (slice 3): `vitest run src/modules/customers/customers.service.test.ts`
reported `46 passed (46)` on Node.js 22. `tsc --noEmit`, `eslint` and
`prettier --check` report nothing. Matching is plain string comparison on
normalized text, so `%` and `_` are ordinary characters; the text length rules
(2 to 100 characters after trimming) belong to the schema of slice 4.

- [x] 3.4 Slice 4: add `customers.schemas.ts` and `customers.router.ts` (query and params parsed inside the handler, response parsed before sending, generic `HttpProblem` details); rerun the router and schema tests.

Green evidence (slice 4): `vitest run src/modules/customers` reported
`3 passed (3)` files and `101 passed (101)` tests on Node.js 22 (46 service, 55 new).
`tsc --noEmit`, `eslint src/modules/customers` and `prettier --check` report
nothing. The first run showed 25 router failures caused by the test app mounting
the router as `app.use(middleware, "/customers", router)`; the test now mounts
the session middleware, the router at `/customers` and the problem handler in
three `app.use` calls. No assertion changed.

- [x] 3.5 Slice 5: add `customers.repository.ts`, wire repository, service and router in `src/app/create-app.ts` after `authenticate`; rerun the integration tests (Docker must be running).
  - [x] 3.5a Repository.
  - [x] 3.5b Wiring in `src/app/create-app.ts`.

Green evidence (slice 5b): after mounting the customers router in
`src/app/create-app.ts`, `vitest run --config vitest.integration.config.ts
src/app/customers-access.integration.test.ts` reported `54 passed | 1 failed (55)`.
The failure was the database-failure log test: the log contained the company
name and the CNPJ, because the shared error handler logs the message of the
original database error. The repository now rethrows a generic error without the
original message or cause; the same command reported `55 passed (55)` and, with
the repository integration test, `70 passed (70)`. `vitest run --exclude
'**/*.integration.test.ts'` reported `377 passed (377)`, `pnpm test:architecture`
`3 passed (3)`, and `tsc --noEmit`, `eslint` and `prettier --check` report nothing.
T14 (no ERP call) and T21 (under 2 seconds) passed as soon as the routes existed.

Green evidence (slice 5a): `vitest run --config vitest.integration.config.ts src/modules/customers/customers.repository.integration.test.ts`
reported `15 passed (15)` on Node.js 22 against a migrated PostgreSQL container.
The unit tests of `src/modules/customers` and `src/shared/time` stay green
(`120 passed`). `tsc --noEmit`, `eslint` and `prettier --check` report nothing.
The portfolio condition is part of the `findMany` and `findFirst` queries, and
the receivable read selects only the number, the amount and the due date.

- [x] 3.6 Slice 6: add `customers.openapi.ts`, register it in `src/app/create-api-contract.ts`, run `pnpm openapi:generate`; rerun the OpenAPI assertions.

Green evidence (slice 6): `vitest run src/modules/customers/customers.openapi.test.ts src/app/create-app.test.ts`
reported `41 passed (41)` on Node.js 22. `pnpm openapi:check` failed with
`openapi.json is stale` before `pnpm openapi:generate` and passed after it; the
regenerated `openapi.json` only adds lines (556 added, none removed) and lists
`GET /api/v1/customers` (responses 200, 400, 401, 403) and
`GET /api/v1/customers/{code}` (responses 200, 400, 401, 403, 404), with the
`search` parameter as `minLength` 2 and `maxLength` 100. `vitest run --exclude
'**/*.integration.test.ts'` reported `384 passed (384)`, `pnpm test:architecture`
`3 passed (3)`, and `tsc --noEmit`, `eslint src` and `prettier --check` report
nothing.

## 4. Refactor

- [x] 4.1 Remove duplication between the search and the record paths, keep the credit functions pure and reusable, delete the placeholder `customers.test.ts`, and confirm no module, `src/shared/erp/` or `src/app` import exists in `src/modules/customers/`.
- [x] 4.2 Rerun every test of the module and the app wiring and confirm they stay green.

Refactor evidence (module, tasks 4.1 and 4.2): a scan of `src/modules/customers`
found no placeholder left, no import of `src/shared/erp/`, another module or
`src/app` (the module imports only `src/shared/*` and libraries), and the credit
functions are pure and exported. No code changed: the only repeated code, the
seven summary fields in the record schema, cannot be shared without either an
`allOf` in the OpenAPI component (tried in slice 4) or a different key order in
`openapi.json`. `vitest run --exclude '**/*.integration.test.ts'` reported
`384 passed (384)`, `pnpm test:architecture` `3 passed (3)`, the customers
integration files `70 passed (70)`, and `pnpm openapi:check` passes.

Refactor evidence (slice 6): the 401 response shared by both routes is built
once in `customers.openapi.ts`; descriptions and schemas are untouched, so
`pnpm openapi:check` passes without regenerating `openapi.json`. `vitest run
src/modules/customers/customers.openapi.test.ts src/app/create-app.test.ts`
reported `41 passed (41)` before and after; `tsc --noEmit`, `eslint` and
`prettier --check` report nothing.

Refactor evidence (slice 5b): `create-app.ts` names the customers service before
mounting the router, and the log tests of the HTTP integration file share
`appLoggingInfo` and `managerAuth`. The repository keeps its five explicit
wrappers: a generic mapping would lose the typing. `vitest run --config
vitest.integration.config.ts src/app/customers-access.integration.test.ts
src/modules/customers/customers.repository.integration.test.ts` reported
`70 passed (70)` before and after; `vitest run --exclude
'**/*.integration.test.ts'` reported `377 passed (377)`, `pnpm test:architecture`
`3 passed (3)`; `tsc --noEmit`, `eslint` and `prettier --check` report nothing.

Refactor evidence (slice 5a): `listCustomers` and `findCustomer` share one
column selection (`summarySelect`) and one projection (`toSummary`); the queries,
the portfolio condition and the selected columns are unchanged. `vitest run
--config vitest.integration.config.ts src/modules/customers/customers.repository.integration.test.ts`
reported `15 passed (15)` before and after, and `vitest run --exclude
'**/*.integration.test.ts' src/modules/customers src/shared/time` reported
`120 passed (120)`; `tsc --noEmit`, `eslint` and `prettier --check` report nothing.

Refactor evidence (slice 4): the router reads the session through one internal
`sessionOf`. Making the record schema extend the summary schema was tried and
dropped: it changed the generated OpenAPI component for `CustomerRecord` into an
`allOf` with a reference, so the flat schema stays. `vitest run
src/modules/customers src/shared/time` reported `120 passed (120)` before and
after; `tsc --noEmit`, `eslint` and `prettier --check` report nothing.

Refactor evidence (slice 3): `search` now reads as filter, sort, cap and
project, using the internal `sortByNameThenCode` (normalizes each name once) and
`toSummary` (picks the documented fields). `vitest run
src/modules/customers/customers.service.test.ts src/shared/time/business-date.test.ts`
reported `65 passed (65)` before and after; `tsc --noEmit`, `eslint` and
`prettier --check` report nothing.

Refactor evidence (slice 2): the service resolves the caller's scope as an
explicit `everyone` / `portfolio` / `nothing` value, `getRecord` uses plain
`if` statements with `forbidden()` and `notFound()` helpers, and the composed
types are interfaces that extend each other. `vitest run
src/modules/customers/customers.service.test.ts src/shared/time/business-date.test.ts`
reported `42 passed (42)` before and after; `tsc --noEmit`, `eslint` and
`prettier --check` report nothing.

Refactor evidence (slice 1): `databaseDateToIsoDay` now reads the UTC date from
`toISOString().slice(0, 10)` and the UTC pinning is commented.
`vitest run src/shared/time/business-date.test.ts` reported `19 passed (19)`
before and after; `tsc --noEmit`, `eslint src/shared/time` and
`prettier --check src/shared/time` report nothing.

## 5. Consolidation

- [x] 5.1 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage` (thresholds kept), `pnpm test:integration`, `pnpm build`, `pnpm openapi:check`, `pnpm spec:validate` and `openspec validate add-customer-lookup --strict --no-interactive`; keep the real output.
- [x] 5.2 Time one search and one record read (T21) and capture the `EXPLAIN ANALYZE` of the query that reads the customers in scope, for the pull request.

Gate evidence (task 5.1), Node.js 22, `VITEST_MAX_WORKERS=2`: `pnpm format:check` passed;
`pnpm verify` passed (typecheck, lint, `384 passed (384)` unit tests, `3 passed (3)`
architecture tests, `spec:validate` `6 passed, 0 failed`, `openapi:check`,
`skills:check`); `pnpm test:coverage` passed with 95.97% statements, 94.11%
branches, 94.81% functions and 97.11% lines, and every new file at 100%
(`customers.repository.ts` is excluded from coverage by `vitest.config.ts` and
proved by the integration tests); `pnpm test:integration` reported
`9 passed (9)` files and `181 passed (181)` tests; `pnpm build` passed;
`openspec validate add-customer-lookup --strict --no-interactive` reported
`Change 'add-customer-lookup' is valid`.

Timing evidence (task 5.2): 20 runs against the real app over a local PostgreSQL
17 container with 150 customers and 600 receivables. Search (a text matching all
150, so the cap of 20 applies): median 6.9 ms, p95 9.2 ms, max 9.8 ms. Record:
median 6.9 ms, p95 9.4 ms, max 12.5 ms. The PRD limit is 2000 ms. These figures
do not include the network latency of the hosted environment.
`EXPLAIN (ANALYZE, BUFFERS)` of the SQL equivalent to the four repository reads,
after `ANALYZE` (the SQL is written by hand; Prisma's own text was not captured):

- Search in a seller portfolio, `WHERE seller_code = $1`: `Seq Scan on customers`,
  75 rows of 150, execution 0.039 ms.
- Search without a portfolio: `Seq Scan on customers`, 150 rows, execution 0.023 ms.
- Record, `WHERE erp_code = $1 AND seller_code = $2 LIMIT 1`: `Seq Scan` under
  `Limit`, execution 0.009 ms.
- Unpaid receivables, `WHERE customer_code = $1 AND paid_on IS NULL`:
  `Seq Scan on receivables`, 4 rows of 600, execution 0.056 ms.

No index exists on `customers.seller_code` or `receivables.customer_code`; at this
size a sequential scan is the cheapest plan, as `design.md` records.

- [x] 5.3 Run `/citi-verify-scope`, then `/citi-close-change`: write `docs/changes/add-customer-lookup.md` from the template with the real validation output, add its row to `docs/changes/README.md`, and record the ADR-0007 decision (created, or `Not applicable` with the reason).

Close evidence (task 5.3): `/citi-verify-scope` resolved the base `origin/develop` and
ran the gates of the CI `quality` job plus `pnpm test:integration` (database
behavior changed); `pnpm test:container` does not apply.
`docs/changes/add-customer-lookup.md` and its index row exist, and the ADR decision
is written down: ADR-0007 was created (status proposed) because the change sets
the seller visibility rule that ADR-0004 left open, which later features reuse.
`pnpm verify` reported `384 passed (384)` unit tests, `3 passed (3)` architecture
tests and `spec:validate` `6 passed, 0 failed` after the documents were added.

- [x] 5.4 Gate 2: a new session runs `/citi-review-change` against the task; a PASS is required before the pull request. Round 1: PASS on `5279963` (1 reviewer, 2026-11-29). Round 2, after the review fixes: PASS on `2e14d44` (1 reviewer, 2026-11-29).
- [x] 5.5 Run `/citi-prepare-pr`: pull request to `develop` titled `S1-18 · Busca e ficha do cliente no servidor (back)`, commits tagged `[task:S1-18]`, with the research plan, the chosen search technique, the T21 timing, the `EXPLAIN ANALYZE`, both gate verdicts and the note that S1-16 should reuse `src/shared/time/business-date.ts`. Opened as pull request #11.
- [x] 5.6 Archive the change only after the user's explicit confirmation immediately before moving it.

## 6. Review fixes

Antonio (`AntonioNetoG`), the project manager, reviewed the pull request on 2026-11-29 and made these fixes on the branch himself.

- [x] 6.1 Merge `develop` (`a5bd655`, S1-10 and S1-13) into the branch. The only conflict was the index of `docs/changes/README.md`: the `develop` rows stay and the `add-customer-lookup` row goes on top.
- [x] 6.2 Specify that an answer or a session that breaks its schema is a server failure: requirement "Response contract and speed" and design D12.
- [x] 6.3 Red: write `src/shared/http/send-validated.test.ts` and the "customers router server faults" tests in `customers.router.test.ts`. Run them and record the failure.

Red evidence (review fix): `vitest run src/shared/http/send-validated.test.ts src/modules/customers/customers.router.test.ts`
reported `7 failed | 25 passed (32)` on Node.js 22. The four router tests fail with
`expected 400 to be 500`: `.parse` turns a broken answer or session into a `ZodError`, which the problem
handler answers with 400, naming internal fields, and does not log. The three helper tests fail with
`expected 500 to be 200` or `expected 'Not implemented.' to be 'A response did not match its schema.'`;
`send-validated.ts` holds only the typed signature, which throws `Not implemented.`, so the imports and
the types resolve.

- [x] 6.4 Green: add `sendValidated` in `src/shared/http/send-validated.ts` and send both answers through it; read the session with `safeParse` and throw a fixed-message error when it breaks the schema.

Green evidence (review fix): the same command reported `32 passed (32)` on Node.js 22; `tsc --noEmit`,
`eslint` and `prettier --check` report nothing. A mutation that keeps the `ZodError` as `cause` makes 4 of
these tests fail. The query and the path still answer 400.

- [x] 6.5 Refactor: none needed. The helper is one function and the router changed only where it sends and reads the session.

- [x] 6.6 Fix the texts: the search ignores punctuation only in the CNPJ (proposal and scenario title), the missing `prompts/S1-18.md` is no longer cited, and the manager's decisions are recorded (ADR-0004 deferred to Sprint 2, 403 versus 404 confirmed).
- [x] 6.7 Rerun the gates on the final code.

Gate evidence (review fixes), Node.js 22.23.2, `VITEST_MAX_WORKERS=2`, after merging `develop` at `a5bd655`:
`pnpm format:check` passed; `pnpm verify` passed (typecheck, lint, `394 passed (394)` unit tests,
`3 passed (3)` architecture tests, `spec:validate` `7 passed, 0 failed`, `openapi:check`, `skills:check`);
`pnpm test:coverage` passed with 96.02% statements, 94.17% branches, 94.85% functions and 97.14% lines;
`pnpm test:integration` reported `9 passed (9)` files and `182 passed (182)` tests; `pnpm build` passed;
`openspec validate add-customer-lookup --strict --no-interactive` reported `Change 'add-customer-lookup' is valid`.
