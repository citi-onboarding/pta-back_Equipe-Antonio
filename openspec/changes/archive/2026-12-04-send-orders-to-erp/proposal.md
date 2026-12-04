## Why

A duplicated order in the ERP means goods shipped twice and a wrong charge. S2-04 hands a `SENDING` order to an `OrderSender` port that production does not implement, so no order reaches the ERP yet. S2-05 creates that order in the ERP at most once (RN-07), even with double clicks, page reloads, timeouts or retries.

## What Changes

- The portal writes to the ERP for the first time: `POST /v1/pedidos` with `Idempotency-Key` = order id, `referenciaPortal` = order id and only the customer code, product codes and quantities (RN-05, RN-14).
- A send ends in `SENT` (with the ERP number), `SEND_ERROR` (retryable) or `DRAFT` (refused by the ERP, with a Portuguese reason) (RN-12).
- **BREAKING** (consumed by S2-06): submit answers the final outcome. `200 {"status":"SENT","erpOrderNumber":n}`, `422 order-refused-by-erp` or `503 order-send-failed`. The `202 {"status":"SENDING"}` is removed.
- **BREAKING**: submitting an order that is `SENDING` answers `409 order-being-sent` instead of `order-not-draft`.
- New route `POST /api/v1/orders/{id}/retry` for the owner: resends a `SEND_ERROR` order, or takes over one stuck in `SENDING` for more than 2 minutes, with the same key and content and without a new credit or eligibility check.
- An uncertain outcome (deadline, 502, 504, 500, transport failure, unreadable success) is checked in the ERP by `referenciaPortal` before any new attempt.
- If the ERP applies other prices or total, the order stays `SENT` with the ERP values and a Portuguese history note.
- An internal approved-send operation for S2-07 (`APPROVED → SENDING`), with no route here.
- The real sender is composed whenever the three existing ERP and quote variables are set.

## Capabilities

### New Capabilities

- `order-delivery`: delivering an order to the ERP at most once, classifying the outcome, reconciling an uncertain one, retrying, and the approved-send seam.

### Modified Capabilities

- `order-submission`: the response of a successful and failed handoff, the conflict for an order being sent, and the published contract.

## Impact

- **Business:** one portal order creates at most one ERP order; a refused order returns to the seller with a reason; a failed one can be sent again.
- **API:** new retry route; new `200`, `409 order-being-sent`, `409 order-not-retryable` and `422 order-refused-by-erp`; `202` removed; `openapi.json` regenerated.
- **Security:** retry is limited to the SELLER owner with the customer still in the portfolio and shares the 10-per-minute limit. The ERP key stays on the server; logs carry only fixed codes, the order id, the failure kind and the HTTP status.
- **Database:** no migration. The existing order states, `erp_order_number`, `updated_at` and history note are enough.
- **Observability:** fixed log codes for key conflict, duplicate or mismatched ERP order, differing totals and stale outcomes.
- **Deployment:** merging turns on real ERP writes wherever `ERP_API_URL`, `ERP_API_KEY` and `ORDER_PRICE_QUOTE_SECRET` are already set. No new variable.
- **Documentation:** new ADR, `docs/erp-api-contract.md`, `.env.example` comment, change summary.
- **In scope:** ERP client order write and order search, sender, claim and outcome persistence, submit and retry routes, approved-send seam, composition.
- **Out of scope:** credit, eligibility and quote rules of S2-04; financial approval and rejection (S2-07); screens (S2-06); web and mobile; a way back from `SEND_ERROR` or `CREDIT_BLOCKED` to `DRAFT` other than an ERP refusal; background resending or reconciliation; `GET /v1/pedidos/{numero}`; migrations; new environment variables; ERP synchronization changes.
