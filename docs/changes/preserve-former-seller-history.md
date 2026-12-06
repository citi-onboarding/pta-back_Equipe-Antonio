---
change_id: preserve-former-seller-history
date: 2026-12-06
status: in-progress
owners: [Alam Guilherme Tavares Menezes]
tags: [customers, sales-dashboard, rn-08, rn-17]
related_adrs: [ADR-0023]
openspec_change: openspec/changes/preserve-former-seller-history/
---

# Former-seller access and ERP revenue attribution

## Objective

Keep the ERP titles a former seller served visible after a customer transfer. Attribute each ERP title in weekly revenue to the seller who served the customer on the Recife issue date.

## Change made

Customer lookup admits the current portfolio and exact matches in the recorded former-seller history. The record distinguishes full from historical access, filters historical titles in the database and skips the unpaid-receivables credit read for historical access. The record reads authorization and data in a single PostgreSQL repeatable-read snapshot. Both historical titles and the ERP side of weekly revenue use the same parameterized attribution expression.

## Resulting behavior

- On the Recife day of a recorded transfer, ERP titles start counting for the new seller. Titles before the first recorded change count for the previous seller of that change. Customers without recorded transfers keep current-seller attribution.
- A former seller sees the titles attributed to them in every period they served. The six credit and eligibility fields are null. Current portfolio, manager and finance access includes all ERP titles and the credit position.
- The authorization status remains 403 for existing customers a seller never served and 404 for unknown codes requested by a seller with a code. The overdue-customers list and order creation still enforce the current portfolio.
- Spreadsheet revenue before 2026-10-01 continues to follow the customer's current seller, as implemented in S2-22. Weekly totals, previous totals and state totals reconcile to the source receivables.

## Impact

The customer record adds required `access` and `titles` fields. Web and mobile consumers must accommodate nullable credit and eligibility fields and choose what to render using the access mode. Customer storage errors remain generic. The existing data model supports these reads, and application rollback restores the previous contract without rewriting stored data.

## Validations executed

Base: `origin/develop` at `300879e`. The change affects database and HTTP behavior, so the quality, coverage, integration, and build gates apply.

| Command                 | Result                                                                                                                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm format:check`     | `All matched files use Prettier code style!`                                                                                                                                                                                                           |
| `pnpm verify`           | Typecheck and lint exited successfully. Unit tests: `69 passed (69)` files and `1528 passed (1528)` tests. Architecture: `3 passed (3)` tests. OpenSpec: `Totals: 24 passed, 0 failed (24 items)`. OpenAPI and agent skill checks exited successfully. |
| `pnpm test:coverage`    | `1528 passed (1528)` tests. Statements 92.89%, branches 90.14%, functions 91.28%, lines 94.21%.                                                                                                                                                        |
| `pnpm test:integration` | `33 passed (33)` files and `800 passed (800)` tests.                                                                                                                                                                                                   |
| `pnpm build`            | `pnpm typecheck && tsc -p tsconfig.build.json` exited with code 0.                                                                                                                                                                                     |
| `pnpm test:container`   | Not applicable. This change adds no migration or production image changes.                                                                                                                                                                             |

The initial `verify` reported two `consistent-type-definitions` lint errors in the record access types. Converting the object type aliases to interfaces resolved both. The table records the passing rerun.

The focused TDD runs preceded the full gates. In slice A the weekly-revenue filter reported 4 failures and 1 pass before implementation, 5 passes after implementation, and 51 passes when both dashboard integration files ran after refactoring. In slice B the added scenarios reported 10 integration failures and 2 contract failures before implementation, then 10 and 2 passes after it. The final customer runs reported 81 integration and 103 unit passes. Slice C repeated the three passing guard and performance cases after the fixture refactor.

### Gate 2 correction evidence

The first review found inconsistent reads across a concurrent transfer and stale seller-attribution wording in the weekly revenue OpenAPI description. The two new regressions failed before the fixes. The final scoped integration command was:

```text
pnpm test:integration src/app/customers-access.integration.test.ts src/modules/customers/customers.repository.integration.test.ts src/modules/sales-dashboard/sales-dashboard.repository.integration.test.ts src/app/sales-dashboard-access.integration.test.ts
Test Files  4 passed (4)
Tests       136 passed (136)
```

After the corrections, `pnpm format:check`, `pnpm verify`, and `pnpm build` exited with code 0. The `verify` rerun reported 1528 unit tests, 3 architecture tests, 24 OpenSpec items, and a matching generated OpenAPI document. The full 800-test integration and coverage results in the table are from before the Gate 2 corrections.

The same reviewer rechecked both corrections against `origin/develop` and recorded Gate 2 PASS.

## Related artifacts

- [Proposal](../../openspec/changes/preserve-former-seller-history/proposal.md), [design](../../openspec/changes/preserve-former-seller-history/design.md) and [tasks](../../openspec/changes/preserve-former-seller-history/tasks.md)
- [Customer lookup delta](../../openspec/changes/preserve-former-seller-history/specs/customer-lookup/spec.md) and [sales dashboard delta](../../openspec/changes/preserve-former-seller-history/specs/sales-dashboard/spec.md)
- [ADR-0023](../adr/0023-seller-at-issue-for-erp-titles.md) records the cross-capability authorization and date policy.

## Usage

Search for the customer with an authenticated seller, then request its record. In a `FORMER_SELLER` record, display the returned titles and treat the null credit and eligibility fields as unavailable. Managers and finance can read the weekly revenue endpoint to see the ERP titles attributed by issue date.

## Implementation notes

`EXPLAIN (ANALYZE, BUFFERS)` ran on PostgreSQL 17 with 150 customers, 600 ERP titles and 50 recorded transfers. The app requests on that fixture took 71.38 ms for seller search, 34.65 ms for the historical record and 42.18 ms for weekly revenue. The isolated test database was also measured with a candidate `(customer_code, erp_changed_at)` index.

| Query             | Existing execution time | Candidate execution time | Shared buffer hits in both plans |
| ----------------- | ----------------------: | -----------------------: | -------------------------------: |
| Seller search     |                0.109 ms |                 0.083 ms |                                4 |
| Historical record |                0.081 ms |                 0.084 ms |                                3 |
| Historical titles |                0.239 ms |                 0.251 ms |                               17 |
| Weekly revenue    |                6.271 ms |                 5.879 ms |                             1160 |

The optimizer used the same sequential scans on the 50-row transfer history in both configurations. The weekly query performed 600 latest-transfer lookups and 550 first-transfer lookups. The candidate index was unused, so this change keeps the existing index and adds no migration.

S2-22's `include-history-in-weekly-revenue` change is merged and still active in OpenSpec. A disposable copy with the S2-21 weekly requirement applied reproduced a strict validation error for S2-22 because its older delta omits the S2-21 scenarios. S2-22 needs to be consolidated first, or its delta reconciled before applying the S2-21 delta.
