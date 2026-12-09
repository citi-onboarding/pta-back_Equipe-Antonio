---
title: ADR-0032
status: proposed
date: 2026-12-09
owners: [Alam Guilherme Tavares Menezes]
tags: [erp, sync, metrics]
supersedes: null
superseded_by: null
---

# 0032: Count ERP orders forward in the synchronization round

## Context

The manager metrics (S3-19) compare the orders the portal sent with all the orders the ERP holds in the same month. The ERP total is stored nowhere: `receivables.erp_order_number` only lists billed orders, `history_orders` ends in September 2026, and `GET /v1/pedidos` has no date filter and returns 50 rows a page. The ERP key, its quota (ADR-0003) and the round deadline are shared with the synchronization rounds, so a read that grows with the listing could starve the other resources.

## Decision

The synchronization round gains a final step that counts the listing forward, in the same lease as the other resources:

- The step runs only after customers, products and receivables finish, and it never changes the round result. It is skipped, with a fixed log code and no order data, when less than 20 seconds of the budget remain, when the round already waited for a 429, or when the ERP refuses the page.
- It reads at most 5 pages of 50 orders per round, from a stored position (`erp_order_count_state`: last page, last order number, the instant counting started and the instant counted through). The first round only fixes that position and counts nothing: there is no backfill. With the production schedule of one round every 30 minutes, this is at most 10 extra reads per hour, and at least one read per round.
- Orders are counted per Recife month of `criadoEm` in `erp_order_month_counts`. Each page's counts and the new position are written in one transaction under the lease, so an interrupted round counts every order once.
- Order numbers must increase and valid creation times must not go back inside a page. Otherwise the page is not counted and the months that were open get the reason `erp_order_listing_unordered`; an order without a valid creation time is not counted and flags its month with `erp_order_date_missing`.
- A month is complete only when counting started before it and the count passed its end with no reason. The portal share is never a number from a partial or flagged month.

Future changes must keep this step bounded, forward-only and unable to fail a round.

## Consequences

### Positive

- The ERP total exists with a stated coverage, using one extra read when nothing is new.
- A failing or slow listing cannot starve customers, products or receivables.
- Reads are idempotent and resumable across rounds.

### Negative

- Months before counting started stay unavailable forever.
- A listing that is not ordered by number and creation time stops the count until someone resets `erp_order_count_state`, which also restarts coverage.
- The listing grows, so a long outage of the step is caught up at 250 orders per round.

## Alternatives considered

### Read the whole listing every round

Unbounded reads against the shared quota. Rejected.

### Derive the total from receivables or the history spreadsheet

Receivables list billed orders only and lag the order; the spreadsheet stops in September 2026. Rejected.

## References

- OpenSpec change `add-monitoring-metrics` and `docs/changes/add-monitoring-metrics.md`.
- ADR-0003, ERP integration boundaries.
