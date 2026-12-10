---
change_id: add-weekly-revenue-seller-state
date: 2026-12-10
status: in-progress
owners: []
tags: [sales-dashboard, weekly-revenue]
related_adrs: [] # Not applicable: local, reversible, additive field.
openspec_change: openspec/changes/add-weekly-revenue-seller-state/
---

# Weekly revenue by seller and state

## Objective

Let the manager's sales analysis pick a seller and see that seller's revenue in every state, pick a state and see every seller in it, or pick both. The weekly revenue answered only the two cuts separately.

## Change made

`GET /api/v1/sales-dashboard/weekly-revenue` gains `bySellerAndState`. The service groups the rows it already reads (each carries seller and state) a third time, by the pair, with the same sums, attribution and exclusions as `bySeller` and `byState`. No new query, route or migration. `openapi.json` is regenerated.

## Resulting behavior

- One entry per seller and state pair with revenue in either week, with `totalCents` and `previousTotalCents` (zero in the week without revenue).
- Ordered by `totalCents` descending, then seller, then state, in code-point order.
- The entries of a seller add up to its `bySeller` entry and the entries of a state to its `byState` entry, in both weeks.
- An empty week gives an empty list. SELLER and ADMIN stay refused.

## Impact

Additive field: current consumers keep working. The mobile app already reads it as optional and fills its seller and state filters from it. The web can adopt it in its own task. No ERP call, no database change, same roles as today.

## Validations executed

- `pnpm exec openspec validate add-weekly-revenue-seller-state --strict`: valid.
- Red: the new service and router tests failed on assertions before the code.
- `vitest` for `src/modules/sales-dashboard` and the HTTP integration file: 88 passed against a local Postgres with all migrations.
- `pnpm typecheck`; gates recorded in the pull request.

## Related artifacts

- Proposal, tasks and spec delta in `openspec/changes/add-weekly-revenue-seller-state/`.
- Plan: `prompts/S2-27-back-seller-state.md` in the coordination root.
- ADR: Not applicable (local, reversible, additive).

## Usage

Request the weekly revenue as a MANAGER or FINANCE user and read `bySellerAndState`.

## Implementation notes

Customers without a state appear with an empty state in all three cuts, as today. Whether to label them (for example "Sem estado") is a question for the product owner.
