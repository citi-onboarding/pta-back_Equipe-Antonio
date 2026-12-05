## Context

S2-04 commits an order to `SENDING` and calls an `OrderSender` port that only tests implement. ADR-0003 keeps `POST` outside the client retry and requires a stable `Idempotency-Key` and reconciliation of an uncertain outcome; ADR-0019 gives S2-05 the ERP creation, idempotency and recovery. The ERP lists orders with no filter by `referenciaPortal` and no documented order, and the Swagger documents only the 409 for a key reused with other content. See proposal.md for motivation.

## ERP probe (team ERP, 2026-12-04)

Run with customer C0010 and product P00046, quantity 1, references `probe-s2-05-b6c2d9b6-1` and `-2`. The listing was empty before it.

| Call                           | Answer                                                                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| First post, key K1             | **503** `application/problem+json`, **yet order 70028 was created** (listed with the reference before any repeat)                   |
| K1, same content (twice)       | 201 with the identical body of 70028; no second order                                                                               |
| K1, quantity 2                 | 409, title `Conflito de idempotência`                                                                                               |
| Key K2, unknown product P99999 | 422, generic `detail`, `erros: [{"campo":"itens.0.produto","mensagem":"produto não existe"}]` (the product code is not in the text) |
| K2, valid content              | 201, order 70029: a 422 does not burn the key                                                                                       |

- Listing: ascending by number with two orders; an empty listing answers `total` 0 and `totalPaginas` 0.
- No new title for C0010 right after the orders.
- Response times between 130 ms and 1 s; the ERP was already warm, so the cold start was not measured.

### Second probe (review, 2026-12-05)

Two simultaneous posts with the same new key and the same content (customer C0010, product P00046, quantity 1, reference `probe-s2-05-concurrent-19c889a3`), authorized by the reviewer (D65): both answered 201 with order **70031** in about 250 ms, and the listing then held one order with that reference. The ERP deduplicates two requests with the same key that arrive together, at least when it is awake. The listing came back with every order carrying `numero`, `status`, `cliente`, `itens` (`produto`, `descricao`, `quantidade`, `precoUnitarioCentavos`, `subtotalCentavos`), `valorTotalCentavos`, `referenciaPortal` and `criadoEm`; an order created without a reference was not observed.

## Goals / Non-Goals

**Goals:** at most one ERP order per portal order; every send ends in an explicit state; recovery from timeouts, failed writes and crashes; one delivery path for submit, retry and the S2-07 approval.

**Non-Goals:** background resending or reconciliation; credit or price rules; approval routes; schema changes; `GET /v1/pedidos/{numero}`.

## Decisions

- **The send answers the final outcome (D1).** `OrderSender.send` returns `sent`, `refused` or `failed`. Rejected: keeping `202 SENDING`, which would need polling and a worker.
- **Key and reference are the order id.** The content comes from one snapshot of the stored order. A resubmission after a 422 may send corrected content under the same key because the refused attempt created nothing; the ERP probe has to confirm it.
- **The lock is a conditional status update** with its history row in one transaction: `DRAFT` in the existing submission commit, `SEND_ERROR`, `APPROVED` or stale `SENDING` in a claim. Rejected: an in-memory lock (lost on restart) and a new lock column (needs a migration).
- **Reconcile first, derived from history.** More than one transition into `SENDING` means an earlier request may exist, so the ERP is searched before posting. It survives a crash without a new column.
- **Search by listing every page.** Absence is conclusive only with every page read and consistent page data; otherwise nothing is posted. Rejected: stopping at the first match (misses duplicates) or relying on an undocumented order.
- **The client posts exactly once per call.** Unknown answers are uncertain, never repeated. Any valid, matching 2xx is success, since the replay status is unverified.
- **503 is uncertain (user decision, 2026-12-04).** The probe showed a 503 whose order had been created. It is checked in the ERP like a 502, which costs one listing read and no extra post. Rejected: storing `SEND_ERROR` without looking, which shows a failure for an order that will be delivered. It departs from the task text ("429/503 → SEND_ERROR") and goes to the PR for review. 429 stays a plain failure.
- **Stale take-over after 120 s (D2),** above the 20 s post plus 15 s search budget.
- **Fenced outcome writes.** `refused` and `failed` require `SENDING` with the claim's `updated_at`; `sent` accepts `SENDING` or `SEND_ERROR`, because proof that the order exists beats a later take-over.
- **A retry checks the customer again, not the limit or the prices (D3, amended by D68 in review).** It first searches the ERP by the reference; only when the ERP holds no such order does it read the customer and its titles from the ERP like a submission and refuse a blocked, inactive, overdue or missing customer (409 `customer-not-eligible`) or one the ERP gives to another seller (403), keeping the order as it is. An order the ERP already holds is adopted even if the customer changed since, and a failed search skips the check and marks the failure; the sender reuses the search instead of reading again. The limit is not checked: the order is already discounted while in `SEND_ERROR` (ADR-0019).
- **A retry from `SEND_ERROR` waits 30 s after the failure (D65, review).** It answers 409 `order-being-sent` before then, so a retry cannot post while the ERP may still be creating the order of the failed attempt. The second probe also showed that the ERP keeps one order for two simultaneous posts with the same key.
- **Writes need an explicit switch (D64, review).** `ERP_ORDER_WRITES=on` composes the delivery; the default `off` keeps submit and retry at 503 even with the three variables, and `on` without them stops the server.
- **The answer says when the ERP values differ (D67, review)** with `valuesChanged`, and the order detail shows `erpOrderNumber` (review 8.2).
- **The ERP values win (D4),** updating item prices and total in the same transaction. This amends the price ownership of ADR-0012 at send time.
- **Refusal reasons are built by the portal.** Only identifiers the portal itself sent are extracted from the ERP problem body.
- **Module boundaries:** the ERP write and search live in `src/shared/erp`; the sender is an adapter inside the orders module behind injected ERP, repository, logger and clock ports; composition stays in `src/app`.

An ADR records the ERP write boundary (cross-feature and hard to reverse).

## Risks / Trade-offs

- [Same key and content creates a second ERP order] → probe the team ERP before production code; stop if so.
- [A 422 burns the key, so a corrected draft always gets 409] → probe; stop and report if so.
- [A timed-out post is processed after the search] → the next retry searches again and reposts only the same key and content.
- [The order listing grows past 15 s of search] → inconclusive, nothing is posted; safe but retry stops working. Report the page count.
- [A request may take about 50 s: 15 s reads, 20 s post, 15 s search] → documented for S2-06.
- [The ERP creates no title for portal orders, so they stay discounted] → observe in the probe and report.
- [S2-04 is still open] → stacked branch from its head; rebase after it merges.

## Migration Plan

No database migration. One new variable, `ERP_ORDER_WRITES` (default `off`): merging enables no ERP write anywhere; real writes start only where someone sets it to `on`, which requires `ERP_API_URL`, `ERP_API_KEY` and `ORDER_PRICE_QUOTE_SECRET`. Rollback: revert the deploy; orders left in `SENDING` or `SEND_ERROR` stay discounted and recoverable after the next deploy.
