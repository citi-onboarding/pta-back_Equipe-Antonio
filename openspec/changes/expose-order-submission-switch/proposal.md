## Why

The web portal decides whether to offer the send and retry controls from its own build variable (`VITE_ORDER_SUBMISSION`), separate from the server switch `ERP_ORDER_WRITES` (D64) that actually decides whether a submission reaches the ERP. Two switches can disagree, and turning submission on takes two deployments. The order detail has to state the server switch so it becomes the single source (task S2-06).

## What Changes

- `GET /api/v1/orders/{id}` returns a required boolean `submissionEnabled`.
- `submissionEnabled` is `true` when the server delivers orders to the ERP (`ERP_ORDER_WRITES=on`) and `false` otherwise, the same condition that makes submit, retry and the approved send answer 503. It is the same for every reader.
- `openapi.json` is regenerated.

**In scope:** the order detail response, its contract and its documentation.

**Out of scope:** any ERP call, route or filter; submit, retry, approval and their answers; `submissionEnabled` on the list, create, replace, submit, retry or finance-queue bodies; any other configuration value; a per-user or per-order "may send now" flag (status, ownership, eligibility, credit and retry waits keep their own answers); web and mobile.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `order-tracking`: reading one order states whether the server delivers orders to the ERP, and the published contract documents the field.

## Impact

- **Business:** turning submission on becomes a single server setting (`ERP_ORDER_WRITES=on`). No business rule changes.
- **API:** additive response field on `GET /api/v1/orders/{id}`; no status code, request or route changes.
- **Security:** the field exposes one boolean that is not secret and the same for every signed-in reader; no other configuration is exposed. Authorization is unchanged.
- **Database migration:** none. No extra query and no ERP call.
- **Observability:** none; the start log of `ERP_ORDER_WRITES` stays.
- **Documentation:** `openapi.json`, `docs/erp-sync-operations.md`, `docs/changes/expose-order-submission-switch.md`. No ADR.
