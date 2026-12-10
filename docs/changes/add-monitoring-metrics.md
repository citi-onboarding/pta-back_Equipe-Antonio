---
change_id: add-monitoring-metrics
date: 2026-12-09
status: in-progress
owners: [Alam Guilherme Tavares Menezes]
tags: [metrics, erp, manager]
related_adrs: [ADR-0032, ADR-0003]
openspec_change: openspec/changes/add-monitoring-metrics/
---

# S3-19 monitoring metrics for the manager

## Objective

Give the sales manager monthly aggregate indicators of the portal (share of ERP orders sent by the portal, credit blocks and decisions, triage corrections, churn contacts and later purchases), each with its coverage, so a missing source is never read as zero.

## Change made

- New module `src/modules/monitoring-metrics` with a read-only repository (raw SQL, one `RepeatableRead` transaction), a pure service for months, coverage and reasons, a router, schemas and OpenAPI; composed in `src/app/create-monitoring-metrics-http.ts` and mounted at `/api/v1/monitoring-metrics`.
- ERP order counter: a final step of the synchronization round (`src/modules/erp-sync/erp-order-count.ts`) using the new `readOrdersPage` of the shared ERP client; state in `erp_order_count_state` and counts in `erp_order_month_counts` (ADR-0032).
- Contract confirmation stores `contract_proposals.corrected_fields`, the number of the 9 confirmable fields the person changed (a count, never values), in the existing confirmation transaction. It is not part of the proposal response.
- One additive migration: `20261209100000_add_monitoring_metrics`.
- `docs/erp-sync-operations.md` documents the extra ERP reads and the log codes.

## Resulting behavior

- `GET /api/v1/monitoring-metrics?from=YYYY-MM&to=YYYY-MM`, manager only (401 without a session, 403 for other roles); without a period it answers the last closed month; at most 12 months; a month that has not started answers 400 with reason `future_month`.
- The share is integer basis points and is null with a reason unless the ERP count of the month is complete.
- A block is null for a month before its source started being measured; `measuredSince` says since when.
- While `ERP_ORDER_WRITES` is off, every month answers `portal_writes_off`.

## Impact

- ERP: up to 5 extra `GET /v1/pedidos` pages per synchronization round after the listings; skipped near the deadline or after a 429. The round result does not change. With the production schedule of one round every 30 minutes, this is at most 10 extra reads per hour, and at least one read per round.
- Database: two new tables and one nullable column; no applied migration was changed.
- Credit blocks: `blockedOrders` counts only orders blocked by the credit limit alone, the only block the order history records (D30 of validate-order-submission); a submission refused for overdue titles or an inactive customer keeps the draft, leaves no event and is not counted.
- The web screen (S3-19 web) depends on this route and on `openapi.json`.
- No customer, order, seller or contract data is returned or logged.
- Business points for the sponsor are in section 10 of the task prompt and in the pull request.

## Validations executed

- `pnpm format:check`: clean.
- `pnpm verify` (typecheck, lint, unit tests 1908, architecture, spec validation, `openapi:check`, skills check): passed.
- `pnpm test:coverage`: 1908 passed; all files 92.94% statements.
- `pnpm build`: passed.
- `openspec validate add-monitoring-metrics --strict`: valid.
- `pnpm test:integration` and `pnpm test:container`: see the pull request.

## Related artifacts

- Proposal, design, specs and tasks: `openspec/changes/add-monitoring-metrics/`.
- ADR-0032: `docs/adr/0032-count-erp-orders-forward-in-the-sync.md`.

## Usage

Sign in as a manager and call `GET /api/v1/monitoring-metrics` (optionally `from` and `to`). The ERP count needs no configuration: it starts at the first round after the deploy.

## Implementation notes

- No backfill: months before counting started stay unavailable.
- A listing that is not ordered stops the count and flags the open months; the recovery is a manual reset of `erp_order_count_state`, which restarts coverage.
- The decider's role is the user's current role, not the role when deciding.
