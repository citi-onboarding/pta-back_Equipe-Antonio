## Why

The web portal shows send, confirm and retry controls on an order without knowing whether the signed-in user may use them: the server refuses those writes to everyone but the seller who owns the order. The order detail has to state that ownership so the web can hide the controls (task S2-06.2, complementing web decision D6).

## What Changes

- `GET /api/v1/orders/{id}` returns a required boolean `isOwner`.
- `isOwner` is `true` only when the reader is a SELLER who created the order and whose current portfolio holds its customer, the same ownership criterion as submit, retry and item replacement. It is `false` for every other reader, including MANAGER, FINANCE and a creator whose customer left the portfolio.
- `openapi.json` is regenerated.

**In scope:** the order detail response, its contract and its documentation.

**Out of scope:** who may read, create, change, send or retry an order; any 403 or 404 answer; `isOwner` on the list, create, replace, submit or retry bodies; "may send now" flags (status, eligibility, credit, retry waits, ERP write switch); any creator data (id, e-mail, name); a live ERP check of the customer's seller on read; web and mobile.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-tracking`: reading one order states whether the signed-in seller owns it, and the published contract documents the field.

## Impact

- **Business:** users who cannot send or retry an order can stop being offered those actions. No business rule changes (RN-07, RN-08, RN-12 stay as they are).
- **API:** additive response field on `GET /api/v1/orders/{id}`; no status code, request or route changes.
- **Security:** no authorization logic changes; the field only states what the server already enforces. Only a boolean is exposed.
- **Database migration:** none. The read selects one more existing column; no extra query and no ERP call.
- **Observability:** none.
- **Documentation:** `openapi.json`, `docs/changes/expose-order-ownership.md`. No ADR.
