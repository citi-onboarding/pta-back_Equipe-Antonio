## Context

New module `src/modules/contracts/` copies the `customers` read pattern (router → service → repository). Today comes from `todayInRecife` with an injected clock (ADR-0008). See proposal.md for motivation. S2-02 (unmerged) also edits `schema.prisma`, `create-app.ts`, `create-api-contract.ts`, `openapi.json` and reserves ADR-0012 and migration `20261201001034_add_orders`; this change branches from `origin/develop` and must sort after that migration.

## Goals / Non-Goals

**Goals:** pure, boundary-tested deadline/situation function; read-only manager route; additive migration; demo seed; safe local import.

**Non-Goals:** write routes (F20), notices (F22), screen (S2-16), pagination, cached or stored situation.

## Decisions

- **Computed on read, never stored.** F20 will write rows later; a stored value would go stale as days pass. Alternative: a view or a daily job — rejected as extra moving parts for dozens of rows.
- **D-ENDS-ON: `ends_on` is the last day of validity** and, with an amendment, the end of the latest amendment. Expired only when today > `ends_on`. Hard to reverse (F20/F22 depend on it) → ADR-0013.
- **Rules order:** expired → notice_overdue → notify_by (days to deadline ≤ window) → on_track. Auto-renewal and amendment flag do not enter the calculation.
- **Pure function** takes `today` and the window as arguments; the service injects clock and window (`CONTRACT_NOTICE_WARNING_DAYS`, int 1–365, default 30). `addDays` is exported from `business-date.ts` to avoid ad-hoc `Date` math.
- **Ordering:** ascending deadline, past first, ties by number (code-point comparison). It is our reading of "nearest deadline", unconfirmed; changing it is a one-line sort change.
- **Customer link:** FK `customer_code → customers.erp_code`; the repository reads the customer in the same query, no module import.
- **CHECK constraints** (`ends_on >= starts_on`, non-negative days and cents) live in the migration SQL only, since Prisma does not model them.
- **Import:** validate the whole file and customer codes before one transaction; errors print only kinds, counts and field paths. The repository rethrows database failures as a generic error without message or cause.
- **Seed:** `prisma/seed-contracts.ts` builds dates from the seed day; `createMany({ skipDuplicates })` keeps existing numbers; missing customers warn on stderr.

## Risks / Trade-offs

- Wrong boundary gives a false "on_track" → table-driven tests at 30/31 days, deadline today, end today/yesterday, month-end, leap year, Recife midnight.
- Real data in Git → only `DEMO-` data and synthetic fixtures; `analysis/data/` is git-ignored; diff searched for real patterns.
- New FK breaks other integration tests → add `contracts` to the two `TRUNCATE` statements in the sales-dashboard repository test.
- Merge conflicts with S2-02 → small edits; regenerate generated files instead of merging them.
- Seed dates drift after the first run → documented; delete `DEMO-` rows and rerun to refresh.
