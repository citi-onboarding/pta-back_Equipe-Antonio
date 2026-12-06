---
change_id: add-monthly-revenue
date: 2026-12-06
status: done
owners: [Kaio]
tags: [sales-dashboard, revenue, history]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-06-add-monthly-revenue/
---

# Monthly revenue since January 2025

## Objective

Give the sales manager and finance the revenue month by month from January 2025, beside the same month of the year before, and the detail of a month by seller and by product category (US-015, task S2-28).

## Change made

- **Shared revenue set** (`sales-dashboard.repository.ts`):
  - the S2-22 union of `receivables` (from 2026-10-01) and `history_receivables` (before it, without the titles whose number and customer the ERP holds) moved into one `Prisma.sql` fragment, `revenueReceivables`. The number-and-customer condition is the rule of the back #39 review, carried into the fragment when `develop` was merged;
  - the fragment also holds the join to `customers`, so the orphan rule and the seller attribution live in one place. S2-21 (back #47) changed that attribution there from the current seller to the seller at the Recife issue date of every title ([ADR-0023](../adr/0023-seller-at-issue-for-erp-titles.md));
  - the weekly query and the three new revenue reads all select from it.
- **New repository reads:**
  - monthly totals grouped by `to_char(issued_on, 'YYYY-MM')`;
  - the month detail rows (`readMonthDetail`): seller sums of a month and, for months of the spreadsheet history, per-receivable category rows. Spreadsheet order items are grouped by product category through `history_receivables.order_number`. A missing product or a receivable without items gives a `NULL` category. Both reads run in one `REPEATABLE READ` transaction, so they see the same data;
  - the pending titles of the latest completed history load (highest `id`, the S2-11 rule): the pending lines of its `titulos.csv` count row (`HISTORY_RECEIVABLES_FILE`), or `null`.
- **Service** (`sales-dashboard.service.ts`):
  - `monthlyRevenue()` builds every month from `MONTHLY_REVENUE_START` (2025-01) to the current month in Recife, returns `coverageStart` (the first loaded spreadsheet receivable, the weekly bound with history, or 2026-10-01 without history, floored at 2025-01-01) and answers `null` for a month that ends before it;
  - `monthlyRevenueDetail(month)` refuses a month after the current one or ending before `coverageStart` with `MonthNotAvailableError` (`not_covered`), naming the first covered month;
  - for months that end before `ERP_RECEIVABLES_START`, it splits each receivable among its categories with `BigInt`. The rounding cents go to the receivable's largest category, the first by name on a tie;
  - it keeps a seller entry whose sum is negative (an ERP reversal) and leaves out entries of 0, so the detail adds up to the series;
  - it throws when the category sum differs from the seller sum, or when a sum passes `Number.MAX_SAFE_INTEGER` (`exactInteger`, shared with the repository).
- **Month helpers:** `monthOf`, `addMonths`, `monthBounds` and `isYearMonth` in `src/shared/time/business-date.ts`.
- **HTTP:**
  - routes `GET /api/v1/sales-dashboard/monthly-revenue` and `GET /api/v1/sales-dashboard/monthly-revenue/{month}` on the existing router, behind `requireRevenueRole`;
  - Zod schemas for the `month` parameter and both bodies, sent through `sendValidated`;
  - OpenAPI registration with 400 (detail only), 401, 403 and the shared 500 (`unexpectedErrorResponse`); both routes are in `api-contract-server-error.test.ts`; `openapi.json` regenerated.
- The week and the month share the mapping of a refused period to 400 with its `reason`.

## Resulting behavior

- The series answers one entry per month from 2025-01 to the current month in Recife:
  - a covered month without revenue is 0; a month that ends before `coverageStart` is `null`, so a database without the history load shows no zeros and no false rise in 2026-10;
  - the month that holds `coverageStart` shows the sum of its covered days, like the partial first week of the weekly revenue;
  - `previousYearCents` is `null` for 2025 months and against an uncovered month;
  - `currentMonthPartial` is always `true`;
  - `historyPending` is the number of titles the latest completed load left pending, or `null`.
- A title in both sources (same number and customer) counts once, in its ERP month with the ERP amount; a number the ERP reuses for another customer keeps both titles. Receivables without a local customer are left out. Revenue followed the customer's current seller; since S2-21 (back #47) it follows the seller at the Recife issue date of each title, and the current seller only for a customer without a recorded transfer ([preserve-former-seller-history](preserve-former-seller-history.md)).
- The detail of a month before 2026-10:
  - `bySeller` and `byCategory` both add up exactly to `totalCents`;
  - receivables of cancelled spreadsheet orders keep counting;
  - receivables without items or with products missing from the copy count under `Sem categoria`.
- The detail of a month from 2026-10 has `byCategory: null`.
- A seller whose month adds up to a negative amount, after an ERP reversal, keeps a negative entry, and the detail still reports the series total.
- A spreadsheet receivable committed while a month detail is being read reaches neither breakdown; the next request shows it.
- `2026-13` or another malformed month answers 400 with validation errors; a month before 2025-01, after the current month or ending before `coverageStart` answers 400 with `reason: "not_covered"`, and the detail names the first covered month.
- MANAGER and FINANCE read the same figures; SELLER and ADMIN get 403; an anonymous caller gets 401.

## Impact

- API: two new read-only operations; existing operations and bodies unchanged. The web screen (S2-29) consumes the new contract once this change is merged.
- No migration and no index. Measured on synthetic data of the spreadsheet volume (8,300 history titles, 14,400 items, 300 ERP titles, PostgreSQL in Testcontainers, 7 runs after a warm-up), median and slowest run:

  | Read                 | Median | Slowest |
  | -------------------- | ------ | ------- |
  | series               | 9 ms   | 13 ms   |
  | detail of March 2026 | 14 ms  | 15 ms   |
  | category rows        | 13 ms  | 15 ms   |
  | weekly revenue       | 5 ms   | 6 ms    |

- Built on the S2-22 branch (back #39). The review of back #43 merged `develop` (back #39 and back #41) into it in `55d693e`, resolving the conflicts in the repository, the service and the index of this folder. Bruno's review push (`09d13dc`, the same merge and rule) was merged into the corrections afterwards.
- Contract for the web task S2-29: `coverageStart` and a nullable `totalCents` in the series, and `historyPending` counting titles. S2-29 had no pull request when the contract changed.

## Validations executed

Run on 2026-12-06 with Node 22.23.2 (logs in the task folder, `tasks/S2-28/logs/` and `tasks/S2-28/gates/`):

- **Refactor of the shared set:**
  - weekly repository and access integration tests 43 passed, unchanged;
  - mutation without the title-number exclusion: 2 weekly tests fail.
- **Month helpers:** Red 13 failed on assertions; Green 46 passed.
- **Series:**
  - service Red 6 failed on assertions;
  - repository Red 5 failed on assertions. The first Green run failed once, because the test used an ERP row issued before 2026-10-01, which never counts; the test data was corrected;
  - Green 20 integration tests passed.
- **Detail:**
  - service Red 14 failed on assertions, plus 1 for zero-revenue entries; repository Red 2 failed on assertions;
  - Green 73 unit tests and 22 integration tests passed;
  - mutations: the remainder given to the first category by name fails 1 test; `Number` arithmetic instead of `BigInt` fails 1 test.
- **HTTP:**
  - router Red 16 failed (routes missing); OpenAPI Red 1 failed on its assertion;
  - Green 192 unit tests and 66 dashboard integration tests passed;
  - mutation without the revenue guard on the monthly routes: 4 access tests fail;
  - mutation without the title-number exclusion: 4 weekly and monthly tests fail.
- **Gate 2 fix:** a request log test on the history month 2026-03 now forbids the category names and figures, which the ERP month used before could not show. Access integration 45 passed; a mutation that logs the category names of the detail fails it (`not to contain 'Cabos'`). After it, on `1a218bc`: `pnpm format:check`, `pnpm lint` and `pnpm typecheck` exit 0, dashboard and access integration 67 passed.
- **Gate 2 suggestions** (asked by Kaio after gate 2):
  - negative seller month: service Red `1 failed | 50 passed` and access Red `1 failed | 45 passed`, both on assertions; Green unit `148 passed`, access `46 passed`;
  - category sum beyond 2^53 − 1: the behavior existed, so the test passed at once; removing the check from `exactCents` fails it (`expected error to be instance of RangeError`);
  - one snapshot: a repository refactor first (one `readMonthDetail` call; unit `148 passed`, integration `68 passed`), then a Red that commits a receivable between the two reads, `1 failed | 23 passed` (`expected true to be false`); Green integration `70 passed`; the transaction without `RepeatableRead` fails the same test;
  - OpenAPI: the `bySeller` description says an entry can be negative; Red `1 failed`, Green `148 passed`.
- **Gates on `8e03f76`** (after the suggestions):
  - `pnpm format:check`, `pnpm verify` (1458 tests), `pnpm build` exit 0;
  - `pnpm test:coverage` exit 0, 95.86% of lines, on the third run: the first stopped with `spawn EPERM` on `customers.router.test.ts`, the second when `tests/delivery/container-health.test.ts` missed its 200 ms limit under load. Neither file is in this change, and the second passes alone;
  - `pnpm test:integration` exit 0: 680 tests in 32 files.
- **Gates on `81e64f4`:**
  - `pnpm format:check` exit 0;
  - `pnpm verify` exit 0 (65 files, 1456 tests; architecture, `spec:validate` 21 passed, `openapi:check`, skills);
  - `pnpm test:coverage` exit 0 (95.8% of lines);
  - `pnpm build` exit 0;
  - `pnpm test:integration` exit 0 on `a783c1f` (documentation only after `81e64f4`): 676 tests in 32 files. An earlier run was stopped by the workstation for low memory, without a result.
- `openspec validate add-monthly-revenue --strict`: `Change 'add-monthly-revenue' is valid`.
- **Review of back #43** (Antonio's session, 2026-12-06, Node 22, after merging `develop`):
  - after the merge, before the corrections: repository integration `1 failed | 24 passed`, the 51234 test with different customers (the `develop` weekly test of a reused number passed through the fragment);
  - number and customer: repository integration `26 passed`; removing `AND e.customer_code = h.customer_code` fails the new monthly test and the weekly test from `develop` (`2 failed | 24 passed`);
  - D1 coverage: service Red `7 failed | 54 passed`, router and contract Red `3 failed | 87 passed`, access Red `3 failed | 48 passed`, all on assertions; Green unit `212 passed`, access `51 passed`;
  - D2 pending titles: repository Red `3 failed | 24 passed`; Green repository and access `78 passed`;
  - gates on the final code: `pnpm format:check` exit 0; `pnpm verify` exit 0 (69 files, 1590 tests; architecture, `spec:validate` 24 passed, `openapi:check`, skills); `pnpm test:coverage` exit 0 (1590 tests, 94.5% of lines); `pnpm build` exit 0; sales-dashboard integration (repository and access) `78 passed`. The whole integration suite runs in CI.
  - after merging Bruno's `09d13dc` (the same develop merge and rule, plus his test of a reused 51234): `pnpm format:check`, `pnpm verify` (1590 tests), `pnpm test:coverage` (94.5% of lines) and `pnpm build` exit 0; sales-dashboard integration `79 passed`.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-12-06-add-monthly-revenue/proposal.md`
- Design: `openspec/changes/archive/2026-12-06-add-monthly-revenue/design.md`
- Specs: `openspec/changes/archive/2026-12-06-add-monthly-revenue/specs/sales-dashboard/spec.md`, merged into `openspec/specs/sales-dashboard/spec.md`
- Tasks: `openspec/changes/archive/2026-12-06-add-monthly-revenue/tasks.md`
- Archived with Antonio's confirmation (D4 of the review of back #43, 2026-12-06).
- ADR: not applicable. The change is local to the sales-dashboard module, reuses RN-17 as S2-22 applied it, and is reversible (design, "ADR evaluation").

## Usage

- `GET /api/v1/sales-dashboard/monthly-revenue` with a MANAGER or FINANCE session.
- `GET /api/v1/sales-dashboard/monthly-revenue/2026-03` for the detail of March 2026.
- Clients read `reason`, never `detail`, to tell a refused month from a malformed one.

## Implementation notes

- TDD ran without a pause between phases while every test passed, as Kaio authorized for this task on 2026-12-06.
- Categories come from the current product copy. A product whose category changed in the ERP moves its old sales too (RN-09).
- `historyPending` counts only pending titles (Antonio's D2 in the review of back #43), read from the count row of `titulos.csv`; a load prepared from a file with another name would answer 0.
- The review of back #43 ran TDD without a pause between phases, as Antonio authorized for the correction.
- Open questions owned by others:
  - whether titles of cancelled orders count (Fernanda; they count until she answers);
  - categories for ERP months (Antonio);
  - the seller of revenue (S2-21).
