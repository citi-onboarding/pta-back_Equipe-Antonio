---
change_id: preserve-former-seller-history
date: 2026-12-06
status: in-progress
owners: [Alam Guilherme Tavares Menezes]
tags: [customers, sales-dashboard, rn-08, rn-17]
related_adrs: [ADR-0023]
openspec_change: openspec/changes/preserve-former-seller-history/
---

# S2-21 former-seller access and revenue by the seller at issue

## Objective

Keep the ERP titles a former seller served visible after a customer transfer. Attribute each revenue title, from the spreadsheet history or the ERP, to the seller who served the customer on the Recife issue date, in the weekly revenue and in the month detail by seller.

## Change made

- Customer lookup admits the current portfolio and exact matches in the recorded former-seller history. The record distinguishes full from historical access, filters historical titles in the database and skips the unpaid-receivables credit read for historical access. The record reads authorization and data in a single PostgreSQL repeatable-read snapshot.
- The record response is published as `z.discriminatedUnion("access", …)`: `CustomerRecordFull` with integer credit fields and `CustomerRecordFormerSeller` with the six null fields. The OpenAPI document carries a `oneOf` with a discriminator on `access`; the response JSON is the same in both modes.
- One parameterized attribution expression (`src/shared/database/seller-at-issue.ts`) serves the historical titles and the shared revenue section `revenueReceivables` of the sales dashboard. Since the merge of S2-28, that section feeds the week, the month series, the month detail by seller and the categories, so the week and the month split revenue by seller in the same way.

## Resulting behavior

- On the Recife day of a recorded transfer, titles start counting for the new seller. Titles before the first recorded change count for the previous seller of that change. Customers without recorded transfers keep current-seller attribution.
- The rule applies to every revenue title: spreadsheet titles before 2026-10-01 and ERP titles from that day. A spreadsheet title of a customer with a recorded transfer counts for the seller before the first transfer; without a transfer, it stays with the current seller, as in S2-22.
- The weekly revenue and the month detail give each title the same seller. The weekly and previous totals, the state breakdown, the monthly series and the categories do not change with a transfer; only the split by seller does.
- A former seller sees the titles attributed to them in every period they served. The six credit and eligibility fields are null. Current portfolio, manager and finance access includes all ERP titles and the credit position.
- The authorization status remains 403 for existing customers a seller never served and 404 for unknown codes requested by a seller with a code. The overdue-customers list and order creation still enforce the current portfolio.

## Impact

The customer record adds required `access` and `titles` fields. Web and mobile consumers must accommodate the null credit and eligibility fields and choose what to render using the access mode; the web portal rejects them today, so this change reaches `main` together with the web task, after the back release of the current `develop`. The mobile app reads only the weekly `bySeller`, whose contract is unchanged. Customer storage errors remain generic. The existing data model supports these reads, and application rollback restores the previous contract without rewriting stored data.

## Validations executed

Base: `origin/develop` at `6400300` (S2-28 merged into the branch). The change affects database and HTTP behavior, so the quality, coverage, integration, and build gates apply. Vitest ran with `--maxWorkers 2`.

| Command                 | Result                                                                                                                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`     | `All matched files use Prettier code style!`                                                                                                                                                                                                           |
| `pnpm verify`           | Typecheck and lint exited successfully. Unit tests: `69 passed (69)` files and `1594 passed (1594)` tests. Architecture: `3 passed (3)` tests. OpenSpec: `Totals: 24 passed, 0 failed (24 items)`. OpenAPI and agent skill checks exited successfully. |
| `pnpm test:coverage`    | `1594 passed (1594)` tests. Statements 93.25%, branches 90.47%, functions 91.91%, lines 94.52%.                                                                                                                                                        |
| `pnpm test:integration` | `33 passed (33)` files and `838 passed (838)` tests.                                                                                                                                                                                                   |
| `pnpm build`            | `pnpm typecheck && tsc -p tsconfig.build.json` exited with code 0.                                                                                                                                                                                     |
| `pnpm test:container`   | Not applicable. This change adds no migration or production image changes.                                                                                                                                                                             |

### Original implementation evidence

The focused TDD runs preceded the full gates. In slice A the weekly-revenue filter reported 4 failures and 1 pass before implementation, 5 passes after implementation, and 51 passes when both dashboard integration files ran after refactoring. In slice B the added scenarios reported 10 integration failures and 2 contract failures before implementation, then 10 and 2 passes after it. Slice C repeated the three passing guard and performance cases after the fixture refactor. The first Gate 2 review found inconsistent reads across a concurrent transfer and stale seller-attribution wording; both regressions failed before their fixes, and the same reviewer recorded Gate 2 PASS on recheck.

### Review corrections (back #47)

- Merge of `origin/develop` (`6400300`): `docs/changes/README.md` keeps both index lines; `sales-dashboard.repository.ts` starts from the `develop` version, whose weekly query reads the shared section.
- Red: the two dashboard integration files reported 9 failures and 79 passes before the rule moved into the shared section (month with a transfer in the middle, same seller in the week and the month, spreadsheet titles before the first transfer in the week and the month, the cutoff test, the HTTP month detail with a transfer, the earlier T04, T05 and T09–T11 cases and the documentation test). The OpenAPI test of the record failed twice before the discriminated union.
- Green: 87 of 88 passed after the rule; the documentation test passed after the descriptions changed. The customer unit tests reported 119 passes after the union.

## Related artifacts

- [Proposal](../../openspec/changes/preserve-former-seller-history/proposal.md), [design](../../openspec/changes/preserve-former-seller-history/design.md) and [tasks](../../openspec/changes/preserve-former-seller-history/tasks.md)
- [Customer lookup delta](../../openspec/changes/preserve-former-seller-history/specs/customer-lookup/spec.md) and [sales dashboard delta](../../openspec/changes/preserve-former-seller-history/specs/sales-dashboard/spec.md)
- [ADR-0023](../adr/0023-seller-at-issue-for-erp-titles.md) records the cross-capability authorization and date policy.
- [S2-28 monthly revenue](add-monthly-revenue.md), whose shared section now carries the seller at issue.

## Usage

Search for the customer with an authenticated seller, then request its record. In a `FORMER_SELLER` record, display the returned titles and treat the null credit and eligibility fields as unavailable. Managers and finance can read the weekly revenue and the month detail to see each title attributed by issue date.

## Implementation notes

`EXPLAIN (ANALYZE, BUFFERS)` ran on PostgreSQL 17 with 150 customers, 600 ERP titles and 50 recorded transfers. The app requests on that fixture took 71.38 ms for seller search, 34.65 ms for the historical record and 42.18 ms for weekly revenue. The isolated test database was also measured with a candidate `(customer_code, erp_changed_at)` index.

| Query             | Existing execution time | Candidate execution time | Shared buffer hits in both plans |
| ----------------- | ----------------------: | -----------------------: | -------------------------------: |
| Seller search     |                0.109 ms |                 0.083 ms |                                4 |
| Historical record |                0.081 ms |                 0.084 ms |                                3 |
| Historical titles |                0.239 ms |                 0.251 ms |                               17 |
| Weekly revenue    |                6.271 ms |                 5.879 ms |                             1160 |

The optimizer used the same sequential scans on the 50-row transfer history in both configurations. The weekly query performed 600 latest-transfer lookups and 550 first-transfer lookups. The candidate index was unused, so this change keeps the existing index and adds no migration.

After the seller moved into the shared section, `EXPLAIN (ANALYZE, VERBOSE)` ran again on the same fixture, in a disposable PostgreSQL 17, for the queries the repository sends:

| Query                               | Seller lookups (SubPlans on `customer_seller_changes`) | Execution time |
| ----------------------------------- | ------------------------------------------------------ | -------------: |
| Week of 2026-11-16                  | 2 (600 and 550 loops)                                  |       5.866 ms |
| Series, 2025-01 to 2026-12          | none                                                   |       0.506 ms |
| Month detail of 2026-11, sellers    | 2 (600 and 550 loops)                                  |       5.576 ms |
| Month detail of 2026-11, categories | none                                                   |       0.399 ms |

The series and the categories do not reference the seller, and PostgreSQL drops the unused column from the shared section, so the section stays one fragment.

S2-22's `include-history-in-weekly-revenue` change is merged and still active in OpenSpec. A disposable copy with the S2-21 weekly requirement applied reproduced a strict validation error for S2-22 because its older delta omits the S2-21 scenarios. Archive S2-22 first, then S2-21: in the opposite order, S2-22 would restore the current-seller rule for spreadsheet titles (ADR-0023).
