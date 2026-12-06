## Why

Fernanda wants the revenue month by month since January 2025, to compare each month with the same month of the year before (US-015, task S2-28, Back 13). The portal only answers one week at a time. Since S2-10 and S2-22, the spreadsheet receivables before 2026-10-01 are in the database and summed with the ERP receivables, so the server can now answer whole months.

## What Changes

- New route `GET /api/v1/sales-dashboard/monthly-revenue`:
  - it returns one entry per month from 2025-01 to the current month in Recife, with `totalCents` and `previousYearCents`, the same month one year before;
  - `previousYearCents` is `null` when that month is before 2025-01 or is not covered;
  - `coverageStart` is the first day the loaded receivables cover, as in the weekly revenue; a month that ends before it has `totalCents: null`, never 0 (review of back #43, D1);
  - the body also carries `currentMonth`, `currentMonthPartial` (the current month has not closed) and `historyPending`.
- New route `GET /api/v1/sales-dashboard/monthly-revenue/{month}` (`YYYY-MM`):
  - it returns the month's `totalCents`, `bySeller` and `byCategory`;
  - `byCategory` is filled only for months before 2026-10-01. Each spreadsheet title is split among the product categories of its order items, in whole cents, so the categories add up exactly to the month's total;
  - for months from 2026-10, `byCategory` is `null`, because the portal does not copy ERP order items (card default; copying them is another task, if Antonio wants it);
  - a month before 2025-01, after the current month or ending before `coverageStart` answers 400 with `reason: "not_covered"`, like the weekly route;
  - a malformed month, such as `2026-13`, answers the usual 400 validation problem.
- Both routes use the weekly revenue rule of S2-22 for which receivables count (RN-17, RN-09):
  - spreadsheet receivables before 2026-10-01 and ERP receivables from that date, each title (number and customer) once, the ERP winning; a number the ERP reuses for another customer keeps both titles;
  - the customer's current seller;
  - receivables without a local customer left out.

  The weekly and monthly queries share one definition of that set, so they cannot drift.

- `historyPending` is the number of titles the latest completed history load left pending (the `pending` lines of `titulos.csv`), chosen by the S2-11 report rule, or `null` without a completed load. It lets the screen warn that old months may be lower.
- Spreadsheet titles of cancelled orders keep counting, as in S2-22, until Fernanda answers the open question.
- Both routes are limited to `MANAGER` and `FINANCE`, with the guard of the weekly revenue. The OpenAPI contract documents them, and `openapi.json` is regenerated.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sales-dashboard`: adds monthly revenue access, the monthly series with the previous-year comparison and the history pending count, the month detail by seller and by product category, the chosen-month coverage, and the safe errors and published contract of the two monthly routes. Existing weekly and overdue requirements do not change.

## Impact

- **Code:**
  - `src/modules/sales-dashboard/`: service, repository, router, schemas, OpenAPI and their tests;
  - `src/shared/time/business-date.ts`: month helpers on the civil calendar;
  - `src/app/sales-dashboard-access.integration.test.ts` and `src/app/create-app.test.ts`.

  The `src/app` composition does not change: the routes mount on the existing router with the existing guard.

- **API:** two new read-only operations; existing operations, bodies and `reason` values unchanged. Contract for the web task S2-29 (the screen): the body shapes above. The web must not call these routes until this pull request is merged.
- **Database:** read only. No migration and no index. The queries read `receivables`, `history_receivables`, `history_order_items`, `products`, `customers`, `sync_runs` and `history_load_counts`. Their cost is measured on synthetic data of the spreadsheet volume before proposing any index.
- **Security:** same roles as the weekly revenue (`SELLER` and `ADMIN` get 403, anonymous gets 401). The bodies carry company-wide revenue by seller name and by category, and no customer data. Test data is synthetic.
- **Observability:** no new log. Request logs keep leaving out the query string and the figures.
- **Documentation:** OpenAPI descriptions, and a change summary in `docs/changes/add-monthly-revenue.md`.
- **Dependencies:** built on the S2-22 branch (`feat/s2-22-semanas-antigas`, back #39). Back #39 and back #41 reached `develop` first, and the review of back #43 merged `develop` into this branch before the merge.
- **Out of scope:**
  - the screen (S2-29), the app and the breakdown by state;
  - copying ERP order items to fill categories from 2026-10;
  - changing the seller attribution (S2-21) or the weekly route;
  - any change to the history load.
