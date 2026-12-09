## Why

A seller needs an auditable way to edit a blocked or rejected order and to release credit held by an order that failed to reach the ERP. Order details need to show the same credit position as submission, and finance decisions must enforce the 20% approval ceiling on the server.

## What Changes

- Add an authorized return to draft with recorded status history and ERP reconciliation for failed or stalled deliveries.
- Show order credit net of in-transit orders, with its ERP or synchronized source, and show whether the reader may request a return.
- Show the limit, basis-point excess and ceiling decision in the finance queue. Check the ceiling again at approval and preserve rejection.
- Update the generated API contract, test coverage and change documentation. No database migration, creator reassignment, approval role, web or mobile work is in scope.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-draft`: return blocked and rejected orders and expose the credit source on draft reads.
- `order-delivery`: recover failed or stalled deliveries only after confirming absence from the ERP.
- `order-tracking`: report current available credit and return eligibility.
- `credit-approval`: expose and enforce the ceiling.

## Impact

- **API** — Adds a return endpoint and new detail, queue and conflict fields.
- **Security** — Requires the seller's current portfolio, fences the status update and prevents a return when ERP presence is unknown. The approval ceiling is checked before the ERP handoff.
- **Database** — Uses existing orders and status history.
- **Observability** — ERP read failures during order detail log the order ID and classified failure only.
- **Documentation** — Updates OpenAPI and records the behavior and approval trade-offs.
