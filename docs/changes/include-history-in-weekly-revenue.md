---
change_id: include-history-in-weekly-revenue
date: 2026-12-05
status: done
owners: [Kaio]
tags: [sales-dashboard, revenue, history]
related_adrs: []
openspec_change: openspec/changes/archive/2026-12-06-include-history-in-weekly-revenue/
---

# Spreadsheet history in the weekly revenue

## Objective

Let the weekly revenue reach weeks before 2026-10-12. Receivables issued before 2026-10-01 come from the spreadsheet history loaded by S2-10, later ones from the ERP copy, and no title counts twice (RN-17, task S2-22).

## Change made

- `sales-dashboard.repository.ts` sums a union of two sources before the existing join on `customers` and the grouping by seller and state:
  - `receivables` rows issued on or after 2026-10-01;
  - `history_receivables` rows issued before 2026-10-01 whose title number and customer the ERP does not hold in its own period (`NOT EXISTS` on `receivables.erp_number` and `customer_code` with `issued_on >= 2026-10-01`).
- The ERP side filters `issued_on >= 2026-10-01` too. The ERP publishes receivables from that date, so the filter only guards against a row issued earlier; such a row is never counted, and its spreadsheet copy counts once.
- A new repository read, `readEarliestHistoryIssueDate`, returns `MIN(issued_on)` of `history_receivables` as `YYYY-MM-DD`, or `null` for an empty table.
- `sales-dashboard.service.ts` replaces the fixed `EARLIEST_WEEK_START` (2026-10-12) with a coverage start read from the data: the earliest history issue date when it is before 2026-10-01. Without such a receivable, S1-16's rule stays: the week and its previous week must start on or after 2026-10-01, so the first week is 2026-10-12, computed from `ERP_RECEIVABLES_START`. The open-week check still runs first and does not read the coverage.
- `ERP_RECEIVABLES_START` is exported from the service and used by the repository, so the cut has one name.
- The OpenAPI descriptions of `GET /api/v1/sales-dashboard/weekly-revenue` and of `WeekNotAvailableProblem.reason` describe both sources and the coverage rule; `openapi.json` is regenerated.

## Resulting behavior

- A week before 2026-10-01 shows the spreadsheet revenue by the customer's current seller and state (Kaio's decision D3, 2026-12-05, as in the S1-16 rule).
- The week of 2026-09-28 to 2026-10-04 joins spreadsheet days (up to 2026-09-30) and ERP days (from 2026-10-01).
- A title held by both sources (same number and customer) counts once, with the ERP amount and issue date, even when the spreadsheet copy falls in an earlier week. A number the ERP reuses for another customer keeps both titles.
- A spreadsheet receivable without a local customer is left out, as an ERP one is.
- With the history loaded, `400` with `reason` `not_covered` only for a week that ends before the coverage start (decision D1). The week that contains the first loaded receivable answers `200`, and its previous week shows 0 cents.
- Without spreadsheet history, the review of 2026-12-06 reverts D1: the weeks of 2026-10-05, 2026-09-28 and earlier are refused with `not_covered` and a detail naming 2026-10-12, and 2026-10-12 answers `200`, as before this change. Otherwise the week of 2026-09-28 would sum only 2026-10-01 to 2026-10-04 without warning, and the week of 2026-10-05 would compare with it, showing a false rise.
- A history load changes the coverage on the next request, without a restart.
- Roles are unchanged: MANAGER and FINANCE read; SELLER and ADMIN get 403; an anonymous caller gets 401.

## Impact

- API contract: same paths, parameters, response schema and `reason` values. Only the descriptions change, and `not_covered` now depends on the loaded data instead of a fixed date.
- pta-web (`follow-revenue-week-coverage`, same task, web #37) stops reading a fixed earliest week and follows the `not_covered` reason. Without spreadsheet history, the week of 2026-10-05 shows "Sem dados para esta semana" again, as before this change; with the history, the web reaches the old weeks.
- No migration: `history_receivables` already exists (S2-10).
- Performance: the query adds a union over `history_receivables` (about 8,300 rows in `titulos.csv`) filtered by date. It was not measured against the full history in this change.

## Validations executed

Run on 2026-12-05 with Node 22 (logs in the task folder, `tasks/S2-22/`):

- Red, service unit tests: 8 failed on assertions, 19 passed. Green: 51 passed.
- Red, repository integration tests: 6 failed on assertions, 8 passed. Green: 14 passed.
- Mutations on the revenue query:
  - without the title-number exclusion, 2 tests fail;
  - counting ERP rows issued before 2026-10-01, 1 test fails.
- Mutation of the service that ignores the history: 2 access integration tests fail.
- Red, OpenAPI test: 1 failed on its assertion. Green: 107 unit tests passed; `pnpm openapi:check` passed.
- After the refactor: 107 unit tests and 43 integration tests passed; `pnpm typecheck` and `pnpm lint` passed.
- Gates on `a6c4daa`: `pnpm format:check`, `pnpm verify` and `pnpm test:coverage` exited 0; `pnpm test:integration` passed 653 tests in 32 files.
- On `3770861` (documentation only after `a6c4daa`): `pnpm format:check` and `pnpm build` exited 0.
- `openspec validate include-history-in-weekly-revenue --strict`: `Change 'include-history-in-weekly-revenue' is valid`.

## Related artifacts

- Proposal: `openspec/changes/archive/2026-12-06-include-history-in-weekly-revenue/proposal.md`
- Design: `openspec/changes/archive/2026-12-06-include-history-in-weekly-revenue/design.md`
- Specs: `openspec/changes/archive/2026-12-06-include-history-in-weekly-revenue/specs/sales-dashboard/spec.md`, merged into `openspec/specs/sales-dashboard/spec.md`
- Tasks: `openspec/changes/archive/2026-12-06-include-history-in-weekly-revenue/tasks.md`
- Archived by the session that reviewed the release from `develop` to `main`, on a decision Antonio delegated to it on 2026-12-06 ("decide, see if it makes sense").
- ADR: not applicable. The change applies RN-17 inside the sales-dashboard module, reuses the S2-10 table without changing it, and is reversible (design, "ADR evaluation").

## Usage

- `GET /api/v1/sales-dashboard/weekly-revenue?weekStart=2026-09-21` with a MANAGER or FINANCE session returns the spreadsheet revenue once the S2-10 load ran.
- The weeks available start at the week that contains the earliest loaded spreadsheet receivable; without spreadsheet history, at 2026-10-12.

## Implementation notes

- TDD ran without a pause between phases while every test passed, as Kaio authorized for this task on 2026-12-05.
- The spreadsheet and the ERP use the same title numbering (S2-10 stores the spreadsheet `id_titulo` as `history_receivables.number`), which the exclusion relies on.
- Monthly revenue (F15) is out of scope.
- The coverage start is the earliest spreadsheet issue date, including a receivable whose customer is not copied yet or whose number the ERP also holds. In that case the first covered week can show zero.
- Residue, recorded only: with the history loaded, when the first spreadsheet receivable does not fall on a Monday, the second week compares with a partial first week (January 2025 in the current files).
- Spreadsheet revenue follows the customer's current seller (D3), like the ERP revenue: [ADR-0004](../adr/0004-seller-assignment-history.md) leaves revenue with the current seller, and task S2-21 changes that for both sources.

## Review of 2026-12-06

- 39.1 (medium): without spreadsheet history, the first week stays 2026-10-12 (service, unit and HTTP tests).
- 39.2 (low): D3 cites ADR-0004 and S2-21.
- 39.5 (low): the spreadsheet title is left out only when the ERP holds the same number for the same customer (repository integration test).
- `docs/changes/add-sales-dashboard.md` still describes the S1-16 limit of 2026-10-12. This change supersedes that part.
