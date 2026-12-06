## Context

- This change is built on the S2-22 branch (`feat/s2-22-semanas-antigas`, back #39), not yet on `develop`. There, `sales-dashboard.repository.ts` unions in one query:
  - `receivables` issued on or after `ERP_RECEIVABLES_START` (2026-10-01, exported by `sales-dashboard.service.ts`);
  - `history_receivables` issued before it, minus the numbers the ERP holds in its period.

  The union is joined to `customers` by `erp_code` and grouped by current seller and state.

- `history_receivables.order_number` names the spreadsheet order of each title. `history_order_items` holds that order's lines, each with `product_code` and `total_cents` (`quantity * unit_price_cents`, zero or more; migration `20261202000000_add_legacy_history`). There is no foreign key to `products`, whose `category` comes from the ERP copy.
- Measured on 2026-12-06 with the source spreadsheets: all 4,634 distinct `num_pedido` values of `titulos.csv` exist as `Nº Pedido` in `Pedidos 2025-2026 - Comercial.xlsx`. The title → order → items link is therefore available for the history months, apart from lines the load quarantined.
- The history load report (S2-11, `history-load.repository.ts`) picks the latest load as the `sync_runs` row of kind `history_load` with result `completed` and the highest `id`. Its `history_load_counts` rows carry `pending` per file.
- ERP order items are not copied: the ERP sync reads customers, products and receivables only, so categories have no source from 2026-10.

## Goals / Non-Goals

**Goals:**

- One definition of "receivables that count as revenue", used by the weekly and the monthly queries.
- Category totals that add up exactly to the month in integer cents, with the allocation rule unit-tested outside the database.
- No migration, no index, and no change to the weekly or overdue behavior.

**Non-Goals:**

- Categories for ERP months, a breakdown by state, caching, or any write.

## Decisions

### 1. One shared receivable set, reused by the week and the month

The S2-22 union moves into one SQL fragment of the repository (`Prisma.sql`), `revenueReceivables`. It also holds the join to `customers`, so the orphan rule and the attribution to the current seller live in one place. It selects `number`, `amount_cents`, `issued_on`, `history_order_number` (the spreadsheet order, `NULL` for ERP rows), `seller` and `state`. The weekly query, the monthly totals, the seller detail and the category rows all select `FROM (revenueReceivables) r`. The cut date stays `ERP_RECEIVABLES_START`; no new constant holds 2026-10-01. A change to the seller of revenue (S2-21) touches this fragment only.

The weekly query is refactored first, under its existing integration tests, without changing its result.

Alternatives considered:

- A database view. Rejected: it needs a migration, and the card asks for none.
- A second copy of the union for the month. Rejected by the card: the two rules would drift.

### 2. Month calendar in the shared business-date helpers

`src/shared/time/business-date.ts` gains pure helpers on the civil calendar: `monthOf(date)`, `addMonths(month, n)`, `monthBounds(month)` (first and last day) and `isYearMonth(value)`. The current month is `monthOf(todayInRecife(now))`, so it follows Recife's midnight like the week (ADR-0008).

### 3. Series from one grouped query, completed in the service

The repository returns `{ month, totalCents }` for months with revenue between 2025-01-01 and the last day of the current month, grouped by `to_char(issued_on, 'YYYY-MM')`. The service:

- builds every month from `2025-01` to the current month, with 0 for missing ones;
- reads `previousYearCents` from the same rows, `null` when the month one year earlier is before `2025-01`.

Alternative considered: `generate_series` in SQL. Rejected: the calendar would live in two places, and the service test can check edge months without a database.

### 4. Category split in the service, per receivable, in whole cents

For a month whose last day is before `ERP_RECEIVABLES_START`, the repository returns one row per receivable and category:

- the receivable `number`, its `amountCents`;
- `category`, `NULL` when the receivable has no item or the product is not in `products`;
- `itemCents`, the order's item total in that category.

Items are joined by `history_order_number`, products by `erp_code`.

The service splits each receivable:

- part = ⌊amount × categoryItems ÷ orderItems⌋, computed with `BigInt`, because the product can pass 2^53;
- the cents left go to the receivable's category with the largest item total, the first by code-point name on a tie;
- a receivable without items, or whose items total 0, goes entirely to `Sem categoria`, and a `NULL` category is named `Sem categoria`.

Because each receivable's parts add up to its amount, the month's categories add up to its total. The same joined receivables feed `bySeller`.

The seller rows and the category rows are read one after the other inside one interactive transaction with `isolationLevel: "RepeatableRead"`, the level `erp-sync.repository.ts` already uses for its run list. PostgreSQL takes the snapshot at the first query, so a load committing between the two reads is invisible to both. A month from 2026-10 needs only the seller rows and runs one query without a transaction. The service still checks that the categories add up to the sellers, as a guard against a defect.

Entries whose sum is 0 are left out of `bySeller` and `byCategory`, but negative ones are kept: the ERP schema (`valorCentavos`, a signed 32-bit integer) and the `receivables` table accept a negative amount, so a reversal can make a seller's month negative, and dropping it would make the detail differ from the series. Spreadsheet amounts cannot be negative (`history_receivables_amount_check`), so category entries are never negative.

The category sums are `BigInt` in the service and are converted with a check against `Number.MAX_SAFE_INTEGER`, as the repository's `toCents` does for SQL sums; a larger sum throws and the client gets 500 instead of an inexact figure.

Alternatives considered:

- Window functions in SQL. Rejected: the rounding rule would be harder to read and could only be tested against PostgreSQL.
- Rounding at month level, with one remainder for the whole month. Rejected: a receivable's parts would not add up to its amount, and the card's "largest category" would be less precise.

For months from 2026-10, the service does not read category rows and answers `byCategory: null`. The check is "the month ends before 2026-10-01", so a month that mixed both sources would also answer `null` rather than a partial split.

### 5. Fixed series range, coverage that follows the loaded history

`MONTHLY_REVENUE_START = "2025-01"` is a service constant (US-015: "desde janeiro de 2025"). The series always lists every month from it to the current month.

Coverage follows the loaded history, like the week (review of back #43, Antonio's D1 on 2026-12-06). Without it, a database without the S2-10 load answered 0 from 2025-01 to 2026-09 and a false rise in 2026-10, the option C of `FLAG-semanas-antes-de-12-10.md` that the team refused for the week.

- `coverageStart` is the date the weekly revenue already uses: the first loaded spreadsheet receivable before 2026-10-01 (`historyStart()`), or `ERP_RECEIVABLES_START` without it, floored at 2025-01-01. The series returns it, as `YYYY-MM-DD`, so the screen knows whether the edge month is whole.
- A month is covered when its last day is on or after `coverageStart`, the week's condition (`week.end < start` → 400).
- In the series, a month that is not covered has `totalCents: null`, and `previousYearCents` is `null` when the month one year earlier is before 2025-01 or not covered. A covered month without receivables stays 0.
- The month that holds `coverageStart` shows the sum of its covered days, with no other mark. This repeats the weekly decision B1 of back #39 (keep the partial week of the first loaded receivable). The residue is the same: twelve months later, that month is compared with a partial month.
- Without history the coverage starts on 2026-10-01, a first day, so October 2026 is whole. No analogue of `FIRST_ERP_ONLY_WEEK_START` is needed: the month compares with the year before, and `previousYearCents` of 2026-10 is `null`.
- The month detail raises `MonthNotAvailableError` with reason `not_covered` for a month after the current one or ending before `coverageStart` (the floor also refuses months before 2025-01). The message names the first covered month. The router maps it to 400 Problem Details with that `reason`, like `WeekNotAvailableError`. A future month is `not_covered`, not `open` (card).

### 6. Pending titles of the latest completed load

One query takes the `sync_runs` row of kind `history_load`, result `completed` and the highest `id`, and reads `pending` of its `history_load_counts` row for the receivables file, `HISTORY_RECEIVABLES_FILE` (`titulos.csv`, the file the release procedure loads and the name the load records):

- `null` without such a run;
- 0 for a completed run without a count row for that file.

Only titles count (Antonio's D2 in the review of back #43, 2026-12-06): a pending title lowers the revenue, while a pending customer or order line only distorts the categories. The card's "títulos pendentes" and the S2-29 warning ("12 títulos da planilha ficaram pendentes") read it this way. It reads the tables directly, the way S2-22 reads `history_receivables`, so no module imports another.

### 7. Contract

- Zod schemas (`sales-dashboard.schemas.ts`) validate the `month` parameter, and both bodies through `sendValidated`.
- The OpenAPI registration documents 401, 403 and 500 for the series, which takes no parameter and has no 400, and 400, 401, 403 and 500 for the month detail. It says that `currentMonthPartial` is always `true` and why `byCategory` can be `null`.
- The 500 response is registered now with `problemSchema`. Back #41 adds the same 500 to every validated route through `unexpectedErrorResponse`, and its test lists those routes. Whoever merges later swaps in the helper and adds the two monthly routes to that list.

### 8. Attribution unchanged

The receivables follow the customer's current seller, like the weekly revenue (Kaio's D3 for S2-22). If S2-21 changes the seller of revenue before this merges, the monthly queries use its rule. If S2-21 lands later, it adjusts both through the shared set.

### ADR evaluation

No ADR:

- the change is local to the sales-dashboard module and reversible;
- it reuses RN-17 as S2-22 applied it;
- the rounding rule is a module decision recorded here.

## Risks / Trade-offs

- [The series and the pending count are separate reads] → A load committing between them can make one series response mix states. Read-only; the next request is consistent. The month detail reads its seller and category rows in one `REPEATABLE READ` transaction, so its breakdowns always see the same data, and the service still checks that they add up.
- [Cost without an index] → The union scans `history_receivables` (≈8,300 lines in the source) and the category rows group `history_order_items` (≈15,000 lines). The queries are timed on synthetic data of that volume before deciding; an index is proposed only if they miss the PRD's 3 s dashboard target.
- [Category comes from today's product copy] → A product whose category changed in the ERP moves its old sales too. Accepted: the ERP prevails (RN-09).
- [`historyPending` depends on the receivables file name] → A load prepared from a file with another name would answer 0. The release procedure loads `titulos.csv`, and the constant names it in one place; a test fixes the name.
- [Without the history loaded, months before 2026-10 have no figure] → They answer `null` and the detail refuses them with `not_covered` (decision 5), so the screen never draws a zero or a false rise.
- [Partial edge month] → The month that holds `coverageStart` sums only its covered days, and the same month one year later compares with it. Kept, like the partial first week of the weekly revenue (B1).
- [PRD US-015 asks for categories in any month] → `null` from 2026-10 is the card's default. Copying ERP items is a decision for Antonio.
- [Stacked on an unmerged branch] → This branch contains S2-22's commits. It merges after back #39. If #39 is squashed, merge `develop` into this branch first.

## Migration Plan

No migration. Deploy with the API. Rollback is reverting the commits; no data changes.
