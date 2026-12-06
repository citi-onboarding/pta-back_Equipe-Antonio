## 1. SDD

- [x] 1.1 Record in the task files the card defaults this change applies: `byCategory: null` from 2026-10, cancelled spreadsheet orders keep counting, current seller as in S2-22. Record also the stacking on the S2-22 branch (back #39).
- [x] 1.2 Write the delta spec for monthly access, series, pending count, seller and category detail, chosen month, and errors and contract.
- [x] 1.3 Pass gate 1 (independent review of the task, the prompt and this change) before any test or production code.

## 2. Refactor first: one shared receivable set

The weekly behavior must not change. Its integration tests are the safety net, so this step runs before any new behavior.

- [x] 2.1 Move the S2-22 union into one SQL fragment of the repository that also exposes `number` and the spreadsheet order number. Make the weekly query read from it, and run the weekly repository and access integration tests unchanged and green.

## 3. Red: the developer writes the failing tests

TDD runs without a pause between phases when every test passes (Kaio, 2026-12-06). A Red run must fail on an assertion, not on an import, a type or the environment. A minimal stub is allowed only so that the failure is an assertion.

- [x] 3.1 Month helpers (`src/shared/time/business-date.test.ts`): `monthOf`, `addMonths` across a year, `monthBounds` for February 2025, February 2028 and December, and `isYearMonth` for `2026-03`, `2026-13`, `2026-3` and `2026-00`.
- [x] 3.2 Service unit tests with a fake repository:
  - the series from `2025-01` to the current month in Recife, including the midnight case of 2026-12-01T02:00:00Z;
  - empty months answered with 0;
  - `previousYearCents` null in 2025 and read from 2025 in 2026;
  - `historyPending` passed through, and `null` passed through;
  - the requested repository range ends on the last day of the current month.
- [x] 3.3 Service unit tests of the detail:
  - `not_covered` for `2024-12` and for the month after the current one, without reading revenue;
  - `2025-01` and the current month accepted;
  - `bySeller` ordering and its sum as `totalCents`;
  - the category split: 10001 into 6001/4000; 100 into 34/33/33 with the remainder by name; the largest category receives the remainder;
  - `Sem categoria` for no items, an unknown product, and items totalling zero;
  - large amounts exact with `BigInt`;
  - `byCategory` null for `2026-10` without reading category rows;
  - a category sum different from the seller sum rejected.
- [x] 3.4 Repository integration tests on PostgreSQL:
  - monthly totals grouped by month across 2026-09/2026-10, with month boundaries;
  - title 51234 in both sources counted once, in the ERP month, with the ERP amount;
  - an orphan left out;
  - seller sums by current seller;
  - category rows per receivable: items of two categories, no items, unknown product, a cancelled order;
  - pending lines: the latest completed load summed over three files, a later running or failed load ignored, 0 for a completed load without count rows, `null` without a completed load.
- [x] 3.5 HTTP tests:
  - router unit tests: both bodies through `sendValidated`; a refusing revenue guard stops both routes before the service is called; `not_covered` 400 with `reason`; malformed `month` 400 validation; generic 500 for a database failure and for a non-integer body;
  - access integration test: `MANAGER` and `FINANCE` 200 with the same figures; `SELLER` and `ADMIN` 403 and anonymous 401 on both routes; `2026-13`, `2024-12` and a future month 400; `2025-01` and the current month 200; a history month whose categories add up to the total through the real stack; the series and the detail agreeing on 2026-09 and 2026-10, around title 51234; an ERP month with `byCategory` null;
  - the request log test extended to the monthly routes;
  - `src/app/create-app.test.ts`: the two operations in the generated contract — the series with 200, 401, 403 and 500 and no 400, the detail with 200, 400, 401, 403 and 500 and the `month` path parameter — and the `byCategory` explanation.

## 4. Green

- [x] 4.1 Add the month helpers to `business-date.ts`.
- [x] 4.2 Add the repository reads: monthly totals, monthly seller sums, category rows, pending lines.
- [x] 4.3 Add `monthlyRevenue` and `monthlyRevenueDetail` to the service, with `MONTHLY_REVENUE_START`, `MonthNotAvailableError`, the category split and the sum check.
- [x] 4.4 Add the schemas, the two routes on the existing router behind `requireRevenueRole`, the OpenAPI registration, and regenerate `openapi.json`.

## 5. Refactor

- [x] 5.1 Remove duplication between the weekly and monthly breakdown ordering, if any, and keep comments current. Keep every test green.

## 6. Consolidation

- [x] 6.1 Time the monthly queries on synthetic data of the spreadsheet volume (about 8,300 history titles and 15,000 items), with a measurement outside the repository. Record the result, and propose an index only if needed.
- [x] 6.2 Run `pnpm format:check`, `pnpm verify`, `pnpm test:coverage`, `pnpm test:integration` and `pnpm build`, and record the output lines.
- [x] 6.3 Run `openspec validate add-monthly-revenue --strict`.
- [x] 6.4 Write `docs/changes/add-monthly-revenue.md` from `docs/templates/change.md`, with the ADR evaluation, and index it.
- [x] 6.5 Pass gate 2 (independent review of the diff), then prepare the pull request body with the research plan and the stacking on S2-22.

## 7. Gate 2 suggestions (Kaio, 2026-12-06)

Kaio asked to apply every non-blocking suggestion of gate 2. Spec and design were updated first.

- [x] 7.1 Keep a seller entry whose month sum is negative, so the detail matches the series (service unit test and access integration test with an ERP reversal).
- [x] 7.2 Read the seller and category rows of a month in one `REPEATABLE READ` transaction (repository integration test that commits a receivable between the two reads).
- [x] 7.3 Cover a category sum beyond 2^53 − 1 cents with a service unit test.
- [x] 7.4 Run the gates again and record the output lines.

## 8. Review of back #43 (Antonio's session, 2026-12-06)

The review plan and Antonio's decisions D1, D2 and D4 come first; spec and design were updated before each test.

- [x] 8.1 Merge `develop` (back #39 and back #41) and keep one revenue fragment with the number-and-customer rule of the back #39 review; the 51234 fixtures use the same customer, and a repository test keeps a number the ERP reuses for another customer in its own month (proved by removing the condition).
- [x] 8.2 Document the monthly 500 with `unexpectedErrorResponse` and list both routes in `api-contract-server-error.test.ts`.
- [x] 8.3 D1: `coverageStart` in the series, `null` for months that end before it, `previousYearCents` `null` against an uncovered month, and `not_covered` in the detail (service, router, contract and access tests first).
- [x] 8.4 D2: `historyPending` counts only the pending titles of `titulos.csv`.
- [x] 8.5 One exact integer conversion for every sum (`exactInteger`).
- [x] 8.6 Run the gates, update the change summary and archive the change with Antonio's confirmation (D4).
