---
title: ADR-0021
status: accepted
date: 2026-12-05
owners: [Bruno Rodrigues]
tags: [erp, orders, idempotency, security]
supersedes: null
superseded_by: null
---

# 0021: One portal order creates at most one ERP order

## Context

S2-05 makes the portal write to the ERP for the first time. A duplicated order means goods shipped twice and a wrong charge (RN-07). ADR-0003 keeps `POST /v1/pedidos` outside the client retry and requires a stable `Idempotency-Key` and reconciliation of uncertain outcomes; ADR-0019 gives S2-05 the ERP creation, idempotency and recovery.

A probe of the team ERP on 2026-12-04 showed that a repeated key with the same content answers 201 with the same order, a repeated key with other content answers 409, a 422 does not use up the key, and **a 503 can be answered after the order was created**. The listing of orders has no filter by `referenciaPortal` and no documented order. A second probe on 2026-12-05 sent two posts with the same new key and content at the same time: both answered 201 with the same order (70031) and the listing held one order with that reference.

The review of the change (decisions D64 to D68 of Antonio, the manager, 2026-12-05) added the items marked below.

## Decision

- **Writes need an explicit switch (D64).** The delivery exists only with `ERP_ORDER_WRITES=on` (default `off`). With `on`, the server refuses to start without `ERP_API_URL`, `ERP_API_KEY` and `ORDER_PRICE_QUOTE_SECRET`, and every start logs whether the writes are on. With `off`, submit and retry answer 503 and nothing reaches the ERP. There is no ERP for testing: `on` creates real orders, which the ERP API cannot delete.
- The `Idempotency-Key` and the `referenciaPortal` are the order id. The content comes only from the stored order, whose items cannot change while it is being sent. It carries no price.
- An order enters `SENDING` only through a conditional update with its history row. A `SENDING` older than 120 seconds can be taken over by a retry; the synthetic `SENDING → SEND_ERROR` line of the takeover carries a fixed system note. A `SEND_ERROR` can be retried only 30 seconds after the failure (D65), in the use case and in the conditional update.
- Each attempt posts at most once. 429, 401, 400 and 409 leave `SEND_ERROR`; 422 returns the order to `DRAFT`. Every other answer, **including 503**, a deadline and a transport failure, is uncertain: the ERP is searched by the reference and only a single order with the same content is adopted.
- When the history shows any line into `SEND_ERROR` (a failure or the synthetic line of a takeover), the ERP is searched before posting: only an attempt that ended without an answer may have created the order. A refusal (422 back to `DRAFT`) created nothing, so an order sent again after refusals only posts (review item 35.2, decided by Antonio on 2026-12-06; it replaces "more than one entry into `SENDING`", which searched before every send after a refusal). The lines are counted in any order: after a hung attempt, a takeover that was refused and a corrected draft, the earlier `SEND_ERROR` still makes the next send search, so an order the hung attempt created late is found rather than posted again. Absence counts only when the pages read are consistent. Otherwise nothing is posted. A row of another order is read only for its number and reference; a row with the searched reference must be complete.
- **Search from the end (review item 35.1, 2026-12-06).** The ERP cannot change, so the search can take an anchor, `notBefore`: the earliest instant at which the ERP may have created the order, which the caller sets to the first entry of the order into `SENDING` minus 10 minutes for clock skew. With it, the search reads the first page for the totals, then reads back from the last page and stops after the first page whose rows were all created before the anchor, so the boundary between that page and the newer one is checked too. Each page read from the end must have `criadoEm` with an offset on every row, `numero` strictly increasing and `criadoEm` never decreasing, also across the page read before it; any doubt sends the search back to every page. A total that changes during the search restarts it once; a second change fails it. Without an anchor (an order with no entry into `SENDING`), every page is read. Each search logs `ORDER_ERP_SEARCH_PAGES` with the pages read and the duration. Every search of a delivery passes the anchor, read from the history: before a post after a failure, after an uncertain answer and the retry's search before its claim, so also on the approval path of ADR-0022. A 201 whose `criadoEm` is before the anchor is still adopted, and logs the error `ORDER_ERP_SEARCH_MISSED` with only the order id and the ERP number: a search from the end could have missed that order.
- A refusal or failure is stored only by the attempt that still holds the claim. A proven acceptance is stored even over a later `SEND_ERROR`; an acceptance of an order the portal already returned to `DRAFT` writes nothing and logs the error `ORDER_ERP_ACCEPTED_UNTRACKED` with the ERP number.
- If the ERP applies other prices or total, its values replace the stored ones, the history says so and the answer carries `valuesChanged: true` for the seller (D67). This amends the price ownership of ADR-0012 at send time.
- A retry first searches the ERP by the reference. When the ERP holds no order with it, the retry reads the customer and its titles from the ERP again and refuses a blocked, inactive, overdue or missing customer, or one of another seller, keeping the order as it is (D68). When the search finds the order, or fails, the customer is not checked: the sender adopts the order found or marks the failure, so an order the ERP already created is never left in `SEND_ERROR` because the customer changed afterwards. The search result goes to the sender, which does not search again. It does not check the limit or the prices again: the order is already discounted from the limit (ADR-0019).
- The submission answers synchronously (D66): the web client must wait up to 90 seconds for submit and retry.
- After a 422, a corrected draft is sent again under the same key, because the refused attempt created nothing.

## Consequences

### Positive

- Double clicks, reloads, timeouts, crashes and failed writes cannot create a second order.
- The recovery state is derived from the database, so it survives a restart.

### Negative

- `ERP_ORDER_WRITES` stays `off` in production until the ERP owner has confirmed the order of the listing and a full read of several pages has been made as proof. Any doubt in the pages read from the end sends the search back to every page, and when that no longer fits in 15 seconds, retries stop posting.
- With the anchor, the search costs the pages of the orders created since the send, not the whole ERP, but it depends on an order of the listing the Swagger does not publish. The checks on each page catch a disorder in the pages read, not in the pages skipped; an order the anchored search misses could be created again on a later post if the ERP has forgotten its key. Each retry also spends up to 4 reads on the customer and its titles and one read per listing page from the team quota, shared with the synchronization. The quota is not published in the Swagger; 20 reads per minute per key is what the `ratelimit-limit` header showed in a measurement on 2026-11-30 (`docs/erp-api-contract.md`): a few retries can make reads wait or fail.
- A request can take 50 to 65 seconds: 15 of ERP reads, up to 15 of search before a repeated post, 20 of post and 15 of search after it.
- A retry right after a failure waits 30 seconds; before that it answers `409 order-being-sent` with `Retry-After` in whole seconds (review item 35.3).
- The guarantee depends on the ERP keeping the idempotency key; the search covers an order already listed.
- An order stuck in `SENDING` waits for a person to retry; nothing resends on its own.
- The ERP created no receivable for the probe orders, so a portal order stays discounted from the limit (ADR-0019).

## Alternatives considered

### Answer 202 and deliver in the background

Needs a worker and polling. The seller gets the final outcome in the response instead.

### Treat 503 as a plain failure

The task text asked for it, but the probe showed an order created by a request answered 503. It would show a failure for an order that will be delivered.

### Repeat the post and rely on the key alone

One more request would hide whether the ERP already holds the order, and the key behavior is not documented for replays.

### A lock column or an in-memory lock

The status already is the lock. A column needs a migration and a memory lock is lost on restart.

## References

- [OpenSpec change](../../openspec/changes/archive/2026-12-04-send-orders-to-erp/)
- [ERP contract and probe](../erp-api-contract.md)
- [ADR-0003](0003-erp-integration-boundaries.md), [ADR-0012](0012-order-draft-ownership-and-price-snapshot.md), [ADR-0019](0019-confirm-prices-before-order-handoff.md)
