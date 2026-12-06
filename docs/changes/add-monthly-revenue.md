---
change_id: add-monthly-revenue
date: 2026-12-06
status: in-progress
owners: [Kaio]
tags: [sales-dashboard, revenue, history]
related_adrs: []
openspec_change: openspec/changes/add-monthly-revenue/
---

# Monthly revenue since January 2025

## Objective

Give the sales manager and finance the revenue month by month from January 2025, beside the same month of the year before, and the detail of a month by seller and by product category (US-015, task S2-28).

## Change made

- **Shared revenue set** (`sales-dashboard.repository.ts`):
  - the S2-22 union of `receivables` (from 2026-10-01) and `history_receivables` (before it, without the numbers the ERP holds) moved into one `Prisma.sql` fragment, `revenueReceivables`;
  - the fragment also holds the join to `customers`, so the orphan rule and the current-seller attribution live in one place;
  - the weekly query and the three new revenue reads all select from it.
- **New repository reads:**
  - monthly totals grouped by `to_char(issued_on, 'YYYY-MM')`;
  - the month detail rows (`readMonthDetail`): seller sums of a month and, for months of the spreadsheet history, per-receivable category rows. Spreadsheet order items are grouped by product category through `history_receivables.order_number`. A missing product or a receivable without items gives a `NULL` category. Both reads run in one `REPEATABLE READ` transaction, so they see the same data;
  - the pending lines of the latest completed history load (highest `id`, the S2-11 rule), summed over its files, or `null`.
- **Service** (`sales-dashboard.service.ts`):
  - `monthlyRevenue()` builds every month from `MONTHLY_REVENUE_START` (2025-01) to the current month in Recife and fills `previousYearCents`;
  - `monthlyRevenueDetail(month)` refuses months outside that range with `MonthNotAvailableError` (`not_covered`);
  - for months that end before `ERP_RECEIVABLES_START`, it splits each receivable among its categories with `BigInt`. The rounding cents go to the receivable's largest category, the first by name on a tie;
  - it keeps a seller entry whose sum is negative (an ERP reversal) and leaves out entries of 0, so the detail adds up to the series;
  - it throws when the category sum differs from the seller sum, or when a category sum passes `Number.MAX_SAFE_INTEGER`.
- **Month helpers:** `monthOf`, `addMonths`, `monthBounds` and `isYearMonth` in `src/shared/time/business-date.ts`.
- **HTTP:**
  - routes `GET /api/v1/sales-dashboard/monthly-revenue` and `GET /api/v1/sales-dashboard/monthly-revenue/{month}` on the existing router, behind `requireRevenueRole`;
  - Zod schemas for the `month` parameter and both bodies, sent through `sendValidated`;
  - OpenAPI registration with 400 (detail only), 401, 403 and 500; `openapi.json` regenerated.
- The week and the month share the mapping of a refused period to 400 with its `reason`.

## Resulting behavior

- The series answers one entry per month from 2025-01 to the current month in Recife, months without revenue included as 0:
  - `previousYearCents` is `null` for 2025 months;
  - `currentMonthPartial` is always `true`;
  - `historyPending` is the latest completed load's pending lines, or `null`.
- A title in both sources counts once, in its ERP month with the ERP amount. Receivables without a local customer are left out. Revenue follows the customer's current seller.
- The detail of a month before 2026-10:
  - `bySeller` and `byCategory` both add up exactly to `totalCents`;
  - receivables of cancelled spreadsheet orders keep counting;
  - receivables without items or with products missing from the copy count under `Sem categoria`.
- The detail of a month from 2026-10 has `byCategory: null`.
- A seller whose month adds up to a negative amount, after an ERP reversal, keeps a negative entry, and the detail still reports the series total.
- A spreadsheet receivable committed while a month detail is being read reaches neither breakdown; the next request shows it.
- `2026-13` or another malformed month answers 400 with validation errors; a month before 2025-01 or after the current month answers 400 with `reason: "not_covered"`.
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

- This change is built on the unmerged S2-22 branch (back #39) and merges after it.
- Back #41 adds a documented 500 to every validated route and lists them in `src/app/api-contract-server-error.test.ts`. Whoever merges second should switch the two monthly 500 responses to `unexpectedErrorResponse` and add both routes to that list.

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

## Related artifacts

- Proposal: `openspec/changes/add-monthly-revenue/proposal.md`
- Design: `openspec/changes/add-monthly-revenue/design.md`
- Specs: `openspec/changes/add-monthly-revenue/specs/sales-dashboard/spec.md`
- Tasks: `openspec/changes/add-monthly-revenue/tasks.md`
- ADR: not applicable. The change is local to the sales-dashboard module, reuses RN-17 as S2-22 applied it, and is reversible (design, "ADR evaluation").

## Usage

- `GET /api/v1/sales-dashboard/monthly-revenue` with a MANAGER or FINANCE session.
- `GET /api/v1/sales-dashboard/monthly-revenue/2026-03` for the detail of March 2026.
- Clients read `reason`, never `detail`, to tell a refused month from a malformed one.

## Implementation notes

- TDD ran without a pause between phases while every test passed, as Kaio authorized for this task on 2026-12-06.
- Categories come from the current product copy. A product whose category changed in the ERP moves its old sales too (RN-09).
- `historyPending` counts pending lines of every spreadsheet file, as the task card defines, so it can exceed the number of pending titles.
- Open questions owned by others:
  - whether titles of cancelled orders count (Fernanda; they count until she answers);
  - categories for ERP months (Antonio);
  - the seller of revenue (S2-21).
