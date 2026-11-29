## 1. SDD

- [x] 1.1 Record decisions B1 (`seller` is the stored seller code), B2 (receivables without a local customer are left out) and B3 (earliest `weekStart` is `2026-10-12`) from Kaio, 2026-11-29, in the task file, the prompt and the proposal.
- [x] 1.2 Write the delta spec for weekly revenue, the chosen week, overdue customers, the seller portfolio, the Recife calendar and safe errors, with authorization and failure scenarios.
- [x] 1.3 Pass gate 1 (independent review of the task, prompt and this change) before any test or production code.

## 2. Red: the developer writes failing tests, one slice at a time

Each slice explains in Portuguese and waits for confirmation before Red, Green and Refactor. A Red run must fail on an assertion, not on an import or the environment.

- [x] 2.1 Recife calendar (unit tests in `src/shared/time/business-date.test.ts`). These tests cover today's civil date at 2026-11-30T01:00Z and 2026-11-30T03:00Z, the last closed week on Sunday night and on Monday, the previous week, the Monday check, and calendar days between two dates across a month boundary.
- [x] 2.2 Chosen week (unit tests of the query schema and the service). These tests cover a valid closed Monday, `2026-10-12` accepted, `2026-10-05` and `2026-09-28` rejected for coverage, `2026-11-25`, `2026-11-2`, `23/11/2026`, `abc`, an empty value, `2026-02-30`, a repeated parameter, the current open week and a future week.
- [x] 2.3 Weekly revenue aggregation (unit tests of the service with a fake repository, then PostgreSQL integration of the repository). These tests cover:
  - totals and breakdowns of both weeks with two sellers and two states;
  - week boundaries on Monday and Sunday, and the receivable issued the next Monday;
  - two distinct receivables of one customer, one paid and one unpaid, each counted once;
  - revenue under the customer's current seller code;
  - a seller with revenue only in the previous week;
  - breakdown ordering with a tie;
  - a receivable without a local customer left out, with totals equal to the sum of each breakdown;
  - a week without receivables giving zeros and empty lists;
  - a chosen `weekStart` reporting the sums of that week and its previous week.
- [x] 2.4 Overdue receivables (unit tests of the service, then PostgreSQL integration of the repository). These tests cover an unpaid past-due receivable with status `EM_ABERTO` (37 days, 1234500 cents), due today and due later excluded, paid after its due date with status `VENCIDO` excluded, two receivables of one customer grouped and ordered, a receivable without a local customer left out, nothing overdue, customer ordering C, B, A, and `asOf` on both sides of Recife midnight.
- [x] 2.5 Access and portfolio (HTTP integration with PostgreSQL, the real S1-01 session guard and an injected clock). These tests cover:
  - weekly revenue: MANAGER and FINANCE 200; SELLER and ADMIN 403; anonymous 401;
  - overdue customers: SELLER, MANAGER and FINANCE 200; ADMIN 403; anonymous 401;
  - seller A and seller B each see only their own customers, and a removed portfolio filter would make the test fail;
  - a seller without a seller code receives an empty list while other portfolios have overdue receivables;
  - `seller` and `sellerCode` query parameters do not change a seller's result;
  - a seller code changed in the database between two requests of the same session;
  - MANAGER and FINANCE see both portfolios.
- [x] 2.6 HTTP contract and errors (Supertest). These tests cover the 200 bodies of both routes against their schemas, 400 Problem Details for each invalid `weekStart` (the coverage refusal names `2026-10-12`), the Sunday-night and Monday default weeks through HTTP with the injected clock, request logs without query values, figures, customer names or tokens, a database failure giving a generic 500 Problem Details without SQL or figures, a computed body outside the schema giving a generic 500 (not a 400) on both routes, the existing `/api/v1/auth` and `/api/v1/erp-sync` routes still answering after the new mount, and the generated OpenAPI listing both operations with `weekStart` and their 200, 400, 401 and 403 responses.

## 3. Green

- [x] 3.1 Add `src/shared/time/business-date.ts` (or reuse the S1-18 helper if it is already in `develop`).
- [x] 3.2 Add the `sales-dashboard` query and response Zod schemas, including the `weekStart` format and Monday checks.
- [x] 3.3 Add the repository with parameterized queries: revenue aggregated by seller code and state for both weeks, overdue rows with the in-query portfolio filter, inner join to customers.
- [x] 3.4 Add the service with the injected clock: closed-week and coverage checks, totals from breakdowns, grouping, days overdue and ordering.
- [x] 3.5 Add the router, the app composition after the session middleware with the role guards and the clock override, and the OpenAPI registration. Regenerate `openapi.json`.

## 4. Refactor

- [x] 4.1 After each Green slice, simplify with the same tests green and record the phase result in the Red, Green and Refactor evidence fields of the pull request description. No separate evidence file is kept in the repository.

## 5. Consolidation

- [x] 5.1 On Node 22, run and record the observed output of:
  - `pnpm format:check`;
  - `pnpm verify`, which includes the typecheck, lint, unit tests, architecture, `openspec validate --all --strict`, `openapi:check` and `skills:check`;
  - `pnpm test:coverage`;
  - `pnpm build`;
  - `pnpm test:integration`.
- [x] 5.2 Write `docs/changes/add-sales-dashboard.md` from the template, with the PRD US-013 deviation (closed week), the provisional seller and state conventions, and decisions B1–B3. Evaluate an ADR for the shared Recife calendar.
- [x] 5.3 Pass gate 2 (independent review of the diff) and prepare the pull request body with the research plan (card item C7) when Kaio authorizes it. Round 1: PASS on `26b44d9` (1 reviewer, 2026-11-29). Round 2, after the review follow-up: PASS on `6a467c1` (1 reviewer, 2026-11-29).

## 6. Review follow-up (Antonio, 2026-11-29)

- [x] 6.1 Rebuild the branch on `develop` after the S1-18 squash (#11), carrying only the S1-16 diff.
- [x] 6.2 Send both responses through the shared `sendValidated` of `src/shared/http/send-validated.ts`; the tests of a body outside the contract also assert the error log.
- [x] 6.3 Give the 400 of a refused week a `reason` member, `open` or `not_covered`, with the spec scenarios, tests and `openapi.json`.
- [x] 6.4 Record Antonio's acceptance of ADR-0008 and his decisions on the revenue seller and on the weeks before 2026-10-12.
