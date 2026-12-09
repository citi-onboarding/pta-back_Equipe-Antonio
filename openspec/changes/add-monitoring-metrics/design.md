## Context

See proposal.md for the motivation. The indicators already have local sources, except the ERP order total, which nothing stores. Source inventory, verified on `77a8534` (origin/develop, 2026-12-09):

| Indicator                      | Local source                                                                                                                                                                                  | Coverage                                      | Gap                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Portal orders confirmed        | `order_status_changes` rows with `to_status = 'SENT'` (one per accepted send; retries create SEND_ERROR/SENDING rows, never a second SENT)                                                    | since the orders migration `20261201001034`   | `ERP_ORDER_WRITES` is `off` in production, so the count is 0 until it is turned on          |
| ERP total orders               | none. `receivables.erp_order_number` lists only billed orders (titles, not orders); `history_orders` is the spreadsheet up to 09/2026; `GET /v1/pedidos` has no date filter, 50 rows per page | none                                          | new counter (D-A)                                                                           |
| Credit blocks                  | `order_status_changes.to_status = 'CREDIT_BLOCKED'`                                                                                                                                           | since orders                                  | S3-12 (back #59) lets one order be blocked again after returning to draft → distinct orders |
| Finance decisions              | `AWAITING_FINANCE → APPROVED / REJECTED` rows with `changed_by_user_id` (FINANCE and MANAGER decide)                                                                                          | since orders                                  | split by the decider's current role                                                         |
| Pending stock                  | `orders.status = 'AWAITING_FINANCE'` now                                                                                                                                                      | snapshot only                                 | no history of the stock; shown "now"                                                        |
| Triage corrections, PDF orders | `order_import_lines` (extracted `product_code`, `quantity`) vs `order_items`                                                                                                                  | since `20261208000000_add_order_import`       | no event at submission; items can still change after a return to draft                      |
| Triage corrections, contracts  | `contract_proposals` (proposed) and `contracts` (confirmed), no link                                                                                                                          | since `20261207000000_add_contract_proposals` | needs a count at confirmation (D-D)                                                         |
| Churn contacts                 | `churn_contacts (customer_code, user_id, contacted_at)`                                                                                                                                       | since `20261207000000_add_churn_risk`         | none                                                                                        |
| Later purchase                 | billed titles (`billedReceivables`, RN-17)                                                                                                                                                    | titles synced hourly                          | purchase = billed title, not portal order                                                   |

Constraints: modules do not import each other; the ERP key, quota (ADR-0003) and round deadline are shared with the synchronization; dates follow Recife (UTC−3 all year).

## Goals / Non-Goals

**Goals:**

- One MANAGER read that aggregates on the server, in one read-only transaction, and states coverage for every block.
- A bounded, idempotent ERP order counter inside the existing sync round.
- A count of contract fields the person changed, written in the existing confirmation transaction.

**Non-Goals:**

- Backfill of the ERP count or of past corrections; history of the pending stock; causal attribution of a return; new events for PDF order corrections.

## Decisions

- **D-A ERP denominator counted in the sync, forward, no backfill.** A final step of a completed round reads `GET /v1/pedidos` from the stored `last_page`, page size 50, at most 5 pages (`maxCounterPages`). First run: read page 1 for `totalPaginas`, read the last page, store `last_page`, `last_numero` (its highest number) and `counting_started_at` = `counted_through` = now, and count nothing. Later runs: re-read `last_page` (the page that holds `last_numero`; it may have grown) and move forward, to the next page only when `totalPaginas` reports it; rows with `numero > last_numero` are counted by the Recife month of `criadoEm`; in the same transaction as the counts, `last_numero` = the page's highest number, `last_page` = the page of the last counted order, and `counted_through` = the latest valid `criadoEm` counted (or the round start when the page is the last of the listing). Rows must have strictly increasing `numero` and non-decreasing valid `criadoEm` inside the page and from the last row of the page read before it in the same round (as the reference search already requires); otherwise the page is not written and every month not yet complete gets `erp_order_listing_unordered`; recovery is manual (reset `erp_order_count_state`, which restarts coverage). A row without a valid `criadoEm` is not attributed: the month of `counted_through` gets `erp_order_date_missing`. Never read past `totalPaginas`; an empty page ends the listing. The step runs after the round outcome is decided, with a deadline 5 seconds before the round's, and any error but a lost lease only skips it with a reason code (`storage_error` for the database); the round composition passes the same client and repository to the service. Completeness is computed on read: month M is complete only when `counting_started_at` < start of M, `counted_through` > end of M and M has no reason. Cost: about 2 reads per hourly round at the current volume.
  - Rejected: reading the whole listing every round (unbounded reads against the shared quota); using `receivables.erp_order_number` (billed orders only, lagging); using `history_orders` (spreadsheet ends in 09/2026).
- **D-B portal numerator:** distinct orders with a SENT row whose `changed_at` is in the Recife month.
- **D-C percent:** integer basis points `floor(portal × 10000 ÷ erp)`, null per the reason precedence in the spec. `ERP_ORDER_WRITES` is read at request time; the server has no history of the switch, so while it is off every month answers `portal_writes_off` (recorded limitation).
- **D-D triage corrections:** PDF orders compared at read time (extracted lines with a product vs current items) for orders whose first exit from DRAFT is in the month; contracts store `contract_proposals.corrected_fields int NULL` in the confirmation transaction, counting the 9 confirmable fields (number, customerCode, startsOn, endsOn, noticeDays, autoRenewal, paymentTermsDays, minimumMonthlyCents, hasAmendment) whose confirmed value differs from the proposed one; a field proposed null and filled counts. Null for older confirmations (`contractsNotMeasured`).
- **D-E contacts and return:** first contact of the customer in the month; a billed title issued on a later Recife date, within 90 days, up to today.
- **D-F period:** `from`/`to` `YYYY-MM`, both or neither, ≤ 12 months, not after the current month, not before 2025-01; default the last closed month.
- **Module shape:** `src/modules/monitoring-metrics` with its own read-only repository (raw SQL with `Prisma.sql`, one `RepeatableRead` transaction), a pure service for months, coverage and reasons, router, schemas and OpenAPI; composed in `src/app/create-monitoring-metrics-http.ts`, which passes `ERP_ORDER_WRITES` and a clock. The counter lives in `erp-sync` (service step + repository state) and uses a new `readOrdersPage` of the shared ERP client, reusing its retry, `Retry-After` and deadline handling. The decider's role is the current `users.role`.

## Risks / Trade-offs

- [ERP quota] → ≤ 5 pages per round, skipped near the deadline or after a 429; documented in `docs/erp-sync-operations.md`.
- [Double counting across interrupted rounds] → one transaction per page keyed by `last_numero`.
- [Missing data shown as zero] → nullable blocks, `measuredSince` and reasons.
- [Unordered or reshuffled ERP listing] → the step stops and flags the months; manual reset loses coverage until a new full month.
- [First percent only after a full month counted after deploy] → the default month shows `erp_count_not_started` until then (accepted, G1-12).
- [Decider role is the current role] → a user whose role changed is attributed to the new role (documented).
- [PDF order edited after a return to draft] → counted as corrections (documented limitation).

## Migration Plan

One additive migration sorted after every migration in develop: `erp_order_month_counts (month date PK, orders int, with_portal_reference int, reason varchar(40) NULL, updated_at timestamptz(3))`, `erp_order_count_state (id int PK default 1, counting_started_at, counted_through timestamptz(3), last_numero int, last_page int)`, and `ALTER TABLE contract_proposals ADD COLUMN corrected_fields int NULL`. Rollback: the route and the step can be removed; the tables and the column are ignored by older code.

## Open Questions

Business points for Antonio (defaults above apply until answered): no-backfill counting vs "indisponível" this sprint (G1-1); numerator from the portal vs ERP rows with `referenciaPortal` (G1-9; both are stored); "voltou a comprar" = billed title after the contact day within 90 days; what S3-26 is (G1-7); keeping contract corrections in this task (G1-11); default period and `portal_writes_off` (G1-12/13).
