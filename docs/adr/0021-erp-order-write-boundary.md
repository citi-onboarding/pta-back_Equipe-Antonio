---
title: ADR-0021
status: proposed
date: 2026-12-04
owners: [Bruno Rodrigues]
tags: [erp, orders, idempotency, security]
supersedes: null
superseded_by: null
---

# 0021: One portal order creates at most one ERP order

## Context

S2-05 makes the portal write to the ERP for the first time. A duplicated order means goods shipped twice and a wrong charge (RN-07). ADR-0003 keeps `POST /v1/pedidos` outside the client retry and requires a stable `Idempotency-Key` and reconciliation of uncertain outcomes; ADR-0019 gives S2-05 the ERP creation, idempotency and recovery.

A probe of the team ERP on 2026-12-04 showed that a repeated key with the same content answers 201 with the same order, a repeated key with other content answers 409, a 422 does not use up the key, and **a 503 can be answered after the order was created**. The listing of orders has no filter by `referenciaPortal` and no documented order.

## Decision

- The `Idempotency-Key` and the `referenciaPortal` are the order id. The content comes only from the stored order, whose items cannot change while it is being sent. It carries no price.
- An order enters `SENDING` only through a conditional update with its history row. A `SENDING` older than 120 seconds can be taken over by a retry.
- Each attempt posts at most once. 429, 401, 400 and 409 leave `SEND_ERROR`; 422 returns the order to `DRAFT`. Every other answer, **including 503**, a deadline and a transport failure, is uncertain: the ERP is searched by the reference and only a single order with the same content is adopted.
- When the history shows more than one entry into `SENDING`, the ERP is searched before posting. The search reads every page; absence counts only when the pages are consistent. Otherwise nothing is posted.
- A refusal or failure is stored only by the attempt that still holds the claim. A proven acceptance is stored even over a later `SEND_ERROR`.
- If the ERP applies other prices or total, its values replace the stored ones and the history says so. This amends the price ownership of ADR-0012 at send time.
- A retry does not check credit, eligibility or prices again: the order is already discounted from the limit (ADR-0019).
- After a 422, a corrected draft is sent again under the same key, because the refused attempt created nothing.

## Consequences

### Positive

- Double clicks, reloads, timeouts, crashes and failed writes cannot create a second order.
- The recovery state is derived from the database, so it survives a restart.

### Negative

- The search lists every ERP order. When that no longer fits in 15 seconds, retries stop posting until the ERP offers a filter.
- A request can take about 50 seconds: 15 of ERP reads, 20 of post and 15 of search.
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
